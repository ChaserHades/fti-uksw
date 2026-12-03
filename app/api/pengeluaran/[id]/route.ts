import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import { publicUserSelect } from "@/lib/public-user";
import { readPengeluaranInput } from "@/lib/pengeluaran-input";
import { MAX_ATTACHMENTS_PER_TRANSACTION } from "@/lib/attachment-validation";
import {
  canMutatePengeluaran,
  canReadPengeluaran,
  compensateUploadedObjects,
  deletePengeluaranWithAttachments,
  lampiranActiveIdInclude,
  lampiranActiveInclude,
  serializePengeluaranResponse,
  stageAttachmentsToStorage,
  type StagedUpload,
} from "@/lib/lampiran-service";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canReadPengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const item = await prisma.pengeluaran.findUnique({
    where: { id },
    include: {
      user: { select: publicUserSelect },
      kelompokPembelian: true,
      barang: true,
      lampiran: lampiranActiveInclude,
    },
  });

  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(serializePengeluaranResponse(item));
}

export async function PUT(req: Request, { params }: Params) {
  const { id } = await params;
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const input = await readPengeluaranInput(req);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });
  const {
    judul,
    keterangan,
    namaBarang,
    progdi,
    nominal,
    tanggal: tanggalStr,
    jenis,
    jenisBukti,
    nomorBukti,
    pembelianKe,
    hasBarangIds,
    barangIds,
    notas,
  } = input.data;

  // Jika ada lampiran baru, periksa kuota total (maks 5 termasuk yang sudah tersimpan & aktif)
  if (notas.length > 0 && typeof prisma.pengeluaran.findUnique === "function") {
    const existing = await prisma.pengeluaran.findUnique({
      where: { id },
      select: {
        id: true,
        notaUrls: true,
        lampiran: lampiranActiveIdInclude,
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const currentCount = (existing.lampiran?.length ?? 0) + (existing.notaUrls?.length ?? 0);
    if (currentCount + notas.length > MAX_ATTACHMENTS_PER_TRANSACTION) {
      return NextResponse.json(
        { error: `Maksimal ${MAX_ATTACHMENTS_PER_TRANSACTION} file lampiran per transaksi.` },
        { status: 400 },
      );
    }
  }

  let staged: StagedUpload[] = [];
  if (notas.length > 0) {
    try {
      staged = await stageAttachmentsToStorage(id, notas);
    } catch {
      return NextResponse.json(
        { error: "Gagal mengunggah file lampiran ke penyimpanan" },
        { status: 500 },
      );
    }
  }

  try {
    let kodePembelian: string | null = null;
    let kelompokPembelianId: string | null = null;

    if (pembelianKe && tanggalStr) {
      const d = new Date(tanggalStr);
      if (!isNaN(d.getTime())) {
        const { buildPurchaseCode } = await import("@/lib/purchase-code");
        kodePembelian = buildPurchaseCode(d, pembelianKe);

        let kelompok = await prisma.kelompokPembelian.findUnique({
          where: { kode: kodePembelian },
        });
        if (!kelompok) {
          kelompok = await prisma.kelompokPembelian.create({
            data: {
              kode: kodePembelian,
              tanggal: d,
              pembelianKe,
            },
          });
        }
        kelompokPembelianId = kelompok.id;
      }
    }

    // Update tidak pernah menghapus atau menimpa lampiran existing maupun notaUrls lama
    const updated = await prisma.pengeluaran.update({
      where: { id },
      data: {
        judul,
        namaBarang,
        progdi,
        deskripsi: keterangan || null,
        nominal,
        tanggal: new Date(tanggalStr),
        jenis: jenis as "PEMBELIAN_ASET" | "MAINTENANCE" | "LAINNYA",
        jenisBukti,
        nomorBukti,
        pembelianKe,
        kodePembelian,
        kelompokPembelianId,
        ...(staged.length > 0
          ? {
              lampiran: {
                create: staged.map((s) => ({
                  id: s.id,
                  storageDriver: s.storageDriver,
                  storageKey: s.storageKey,
                  originalName: s.originalName,
                  mimeType: s.mimeType,
                  sizeBytes: s.sizeBytes,
                  sha256: s.sha256,
                  uploadedById: session.id,
                })),
              },
            }
          : {}),
        ...(hasBarangIds && {
          barang: { set: barangIds.map((bId) => ({ id: bId })) },
        }),
      },
      include: {
        user: { select: publicUserSelect },
        lampiran: lampiranActiveInclude,
      },
    });

    if (hasBarangIds && kelompokPembelianId && barangIds.length > 0) {
      await prisma.barang.updateMany({
        where: { id: { in: barangIds } },
        data: { kelompokPembelianId },
      });
    }

    const attachmentSuffix =
      staged.length > 0
        ? ` (+${staged.length} lampiran, ID: ${staged.map((s) => s.id).join(", ")})`
        : "";

    await prisma.logAktivitas.create({
      data: {
        aksi: "UPDATE",
        entitas: "PENGELUARAN",
        entitasId: updated.id,
        detail: `Memperbarui pengeluaran: ${updated.judul}${attachmentSuffix}`,
        userId: session.id,
      },
    });

    return NextResponse.json(serializePengeluaranResponse(updated));
  } catch {
    if (staged.length > 0) {
      await compensateUploadedObjects(staged.map((s) => s.storageKey));
    }
    return NextResponse.json({ error: "Gagal memperbarui pengeluaran" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const { id } = await params;
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const result = await deletePengeluaranWithAttachments({
    prismaClient: prisma,
    pengeluaranId: id,
    actorId: session.id,
  });

  if (result.outcome === "not_found") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (result.outcome === "pending_retry") {
    return NextResponse.json(
      { error: result.error, retryable: true },
      { status: result.httpStatus },
    );
  }
  if (result.outcome === "db_failed") {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  return NextResponse.json({ message: "Deleted" });
}
