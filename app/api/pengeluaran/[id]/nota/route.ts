import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import { publicUserSelect } from "@/lib/public-user";
import {
  AttachmentValidationError,
  validateUploadedFiles,
} from "@/lib/attachment-validation";
import {
  canMutatePengeluaran,
  compensateUploadedObjects,
  deleteAttachmentReliably,
  LAMPIRAN_STATUS_PENDING_DELETE,
  lampiranActiveIdInclude,
  lampiranActiveInclude,
  serializePengeluaranResponse,
  stageAttachmentsToStorage,
  type StagedUpload,
} from "@/lib/lampiran-service";

type Params = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Params) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const pengeluaran = await prisma.pengeluaran.findUnique({
    where: { id },
    include: { lampiran: lampiranActiveIdInclude },
  });
  if (!pengeluaran) {
    return NextResponse.json({ error: "Data tidak ditemukan" }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Body permintaan harus berupa form data" }, { status: 400 });
  }

  const rawEntries = formData.getAll("nota");
  if (rawEntries.length === 0) {
    return NextResponse.json({ error: "File nota tidak ditemukan" }, { status: 400 });
  }
  const files: File[] = [];
  for (const entry of rawEntries) {
    if (typeof entry === "string") {
      return NextResponse.json({ error: "Nota harus berupa file" }, { status: 400 });
    }
    if (entry.size === 0) {
      return NextResponse.json({ error: "File nota tidak ditemukan atau kosong" }, { status: 400 });
    }
    files.push(entry);
  }

  const existingCount = (pengeluaran.lampiran?.length ?? 0) + (pengeluaran.notaUrls?.length ?? 0);

  let validated;
  try {
    validated = await validateUploadedFiles(files, existingCount);
  } catch (err) {
    if (err instanceof AttachmentValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "File lampiran tidak valid" }, { status: 400 });
  }

  let staged: StagedUpload[] = [];
  try {
    staged = await stageAttachmentsToStorage(id, validated);
  } catch {
    return NextResponse.json(
      { error: "Gagal mengunggah file lampiran ke penyimpanan" },
      { status: 500 },
    );
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.pengeluaran.update({
        where: { id },
        data: {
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
        },
        include: {
          user: { select: publicUserSelect },
          lampiran: lampiranActiveInclude,
        },
      });

      await tx.logAktivitas.create({
        data: {
          aksi: "CREATE",
          entitas: "PENGELUARAN",
          entitasId: id,
          detail: `Mengunggah ${staged.length} lampiran (ID: ${staged.map((s) => s.id).join(", ")}) pada pengeluaran ${pengeluaran.judul}`,
          userId: session.id,
        },
      });

      return next;
    });

    return NextResponse.json(serializePengeluaranResponse(updated));
  } catch {
    await compensateUploadedObjects(staged.map((s) => s.storageKey));
    return NextResponse.json(
      { error: "Gagal menyimpan metadata lampiran" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request, { params }: Params) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  let body: { attachmentId?: string; legacyIndex?: number; url?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body permintaan harus berupa JSON valid" }, { status: 400 });
  }

  // Jalur 1: Hapus lampiran baru berbasis attachmentId (atau URL /api/lampiran/<id>)
  const attachmentId =
    body.attachmentId ??
    (typeof body.url === "string" && body.url.startsWith("/api/lampiran/")
      ? body.url.slice("/api/lampiran/".length).split("?")[0]
      : undefined);

  if (attachmentId) {
    const result = await deleteAttachmentReliably({
      prismaClient: prisma,
      attachmentId,
      actorId: session.id,
      expectedPengeluaranId: id,
    });

    if (result.outcome === "not_found") {
      return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
    }
    if (result.outcome === "in_progress") {
      return NextResponse.json(
        {
          error: result.error,
          id: result.id,
          pengeluaranId: result.pengeluaranId,
          status: LAMPIRAN_STATUS_PENDING_DELETE,
        },
        { status: 409 },
      );
    }
    if (result.outcome === "log_failed") {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }
    if (result.outcome === "pending_retry") {
      return NextResponse.json(
        {
          error: result.error,
          retryable: true,
          code: result.code,
          id: result.id,
          pengeluaranId: result.pengeluaranId,
          status: LAMPIRAN_STATUS_PENDING_DELETE,
        },
        { status: result.httpStatus },
      );
    }

    const updated = await prisma.pengeluaran.findUniqueOrThrow({
      where: { id },
      include: {
        user: { select: publicUserSelect },
        lampiran: lampiranActiveInclude,
      },
    });
    return NextResponse.json(serializePengeluaranResponse(updated));
  }

  // Jalur 2: Kompatibilitas transisi untuk lampiran legacy di notaUrls
  const pengeluaran = await prisma.pengeluaran.findUnique({ where: { id } });
  if (!pengeluaran) {
    return NextResponse.json({ error: "Data tidak ditemukan" }, { status: 404 });
  }

  let targetIdx: number | null = null;
  if (typeof body.legacyIndex === "number" && Number.isInteger(body.legacyIndex)) {
    targetIdx = body.legacyIndex;
  } else if (typeof body.url === "string") {
    const legacyRouteMatch = body.url.match(/^\/api\/pengeluaran\/[^/]+\/nota\/(\d+)$/);
    if (legacyRouteMatch) {
      targetIdx = Number(legacyRouteMatch[1]);
    } else {
      const found = pengeluaran.notaUrls.indexOf(body.url);
      if (found >= 0) targetIdx = found;
    }
  }

  if (targetIdx === null || targetIdx < 0 || targetIdx >= pengeluaran.notaUrls.length) {
    return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
  }

  const newUrls = pengeluaran.notaUrls.filter((_, idx) => idx !== targetIdx);

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.pengeluaran.update({
      where: { id },
      data: { notaUrls: { set: newUrls } },
      include: {
        user: { select: publicUserSelect },
        lampiran: lampiranActiveInclude,
      },
    });
    await tx.logAktivitas.create({
      data: {
        aksi: "DELETE",
        entitas: "PENGELUARAN",
        entitasId: id,
        detail: `Menghapus lampiran legacy #${targetIdx + 1} pada pengeluaran ${pengeluaran.judul}`,
        userId: session.id,
      },
    });
    return next;
  });

  return NextResponse.json(serializePengeluaranResponse(updated));
}
