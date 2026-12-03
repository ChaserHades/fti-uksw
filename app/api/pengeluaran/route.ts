import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import { publicUserSelect } from "@/lib/public-user";
import { pengeluaranQuery, readPengeluaranInput } from "@/lib/pengeluaran-input";
import {
  canMutatePengeluaran,
  canReadPengeluaran,
  compensateUploadedObjects,
  lampiranActiveInclude,
  serializePengeluaranResponse,
  stageAttachmentsToStorage,
  type StagedUpload,
} from "@/lib/lampiran-service";

export async function GET(req: Request) {
  const { session, error } = await checkApiAuth();
  if (error) return error;
  if (!canReadPengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const searchParams = new URL(req.url).searchParams;
  const query = pengeluaranQuery.safeParse({
    jenis: searchParams.get("jenis") || "",
    limit: searchParams.get("limit") || "50",
  });
  if (!query.success)
    return NextResponse.json({ error: query.error.issues[0].message }, { status: 400 });
  const { jenis, limit } = query.data;
  const search = searchParams.get("search") || "";
  const cursor = searchParams.get("cursor");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const where: any = {};
  if (jenis && ["PEMBELIAN_ASET", "MAINTENANCE", "LAINNYA"].includes(jenis)) {
    where.jenis = jenis;
  }

  if (search) {
    where.OR = [
      { judul: { contains: search, mode: "insensitive" } },
      { kodePembelian: { contains: search, mode: "insensitive" } },
      { nomorBukti: { contains: search, mode: "insensitive" } },
    ];
  }

  const [list, totalCount] = await Promise.all([
    prisma.pengeluaran.findMany({
      take: limit + 1,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      where,
      orderBy: { tanggal: "desc" },
      include: {
        user: { select: publicUserSelect },
        lampiran: lampiranActiveInclude,
      },
    }),
    prisma.pengeluaran.count({ where }),
  ]);

  let nextCursor: string | null = null;
  if (list.length > limit) {
    list.pop();
    nextCursor = list[list.length - 1].id;
  }

  const data = list.map((item) => serializePengeluaranResponse(item));
  return NextResponse.json({ data, nextCursor, totalCount });
}

export async function POST(req: Request) {
  const { session, error } = await checkApiAuth();
  if (error) return error;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const input = await readPengeluaranInput(req);
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });
  const {
    judul,
    namaBarang,
    progdi,
    deskripsi,
    nominal,
    tanggal,
    jenis,
    jenisBukti,
    nomorBukti,
    notas,
    pembelianKe,
    barangIds,
  } = input.data;

  // Generate kodePembelian: mmyyyy-nnn (Sebagai wadah/kelompok pembelian)
  let kodePembelian: string | null = null;
  let kelompokPembelianId: string | null = null;

  if (pembelianKe !== null) {
    const { buildPurchaseCode } = await import("@/lib/purchase-code");
    kodePembelian = buildPurchaseCode(tanggal, pembelianKe);

    let kelompok = await prisma.kelompokPembelian.findUnique({
      where: { kode: kodePembelian },
    });
    if (!kelompok) {
      kelompok = await prisma.kelompokPembelian.create({
        data: {
          kode: kodePembelian,
          tanggal: new Date(tanggal),
          pembelianKe,
        },
      });
    }
    kelompokPembelianId = kelompok.id;
  }

  const pengeluaranId = randomUUID();
  let staged: StagedUpload[] = [];

  if (notas.length > 0) {
    try {
      staged = await stageAttachmentsToStorage(pengeluaranId, notas);
    } catch {
      return NextResponse.json(
        { error: "Gagal mengunggah file lampiran ke penyimpanan" },
        { status: 500 },
      );
    }
  }

  try {
    const pengeluaran = await prisma.pengeluaran.create({
      data: {
        id: pengeluaranId,
        judul: judul.trim(),
        namaBarang: namaBarang || null,
        progdi: progdi || null,
        deskripsi: deskripsi?.trim() || null,
        nominal,
        tanggal: new Date(tanggal),
        jenis: jenis as "PEMBELIAN_ASET" | "MAINTENANCE" | "LAINNYA",
        jenisBukti: jenisBukti || null,
        nomorBukti: nomorBukti || null,
        // Lampiran baru tidak lagi disimpan sebagai Base64 ke notaUrls
        notaUrls: [],
        kodePembelian,
        pembelianKe,
        userId: session.id,
        kelompokPembelianId,
        ...(barangIds.length > 0 ? { barang: { connect: barangIds.map((id) => ({ id })) } } : {}),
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
      },
      include: {
        user: { select: publicUserSelect },
        lampiran: lampiranActiveInclude,
      },
    });

    if (kelompokPembelianId && barangIds.length > 0) {
      await prisma.barang.updateMany({
        where: { id: { in: barangIds } },
        data: { kelompokPembelianId },
      });
    }

    const attachmentSuffix =
      staged.length > 0
        ? ` dengan ${staged.length} lampiran (ID: ${staged.map((s) => s.id).join(", ")})`
        : "";

    await prisma.logAktivitas.create({
      data: {
        aksi: "CREATE",
        entitas: "PENGELUARAN",
        entitasId: pengeluaran.id,
        detail: `Menambahkan cashflow baru: ${pengeluaran.judul}${attachmentSuffix}`,
        userId: session.id,
      },
    });

    return NextResponse.json(serializePengeluaranResponse(pengeluaran), { status: 201 });
  } catch {
    if (staged.length > 0) {
      await compensateUploadedObjects(staged.map((s) => s.storageKey));
    }
    return NextResponse.json({ error: "Gagal menyimpan data pengeluaran" }, { status: 500 });
  }
}
