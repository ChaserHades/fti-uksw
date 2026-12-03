import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import {
  buildStreamingFileResponse,
  canMutatePengeluaran,
  canReadPengeluaran,
  deleteAttachmentReliably,
  LAMPIRAN_STATUS_ACTIVE,
  LAMPIRAN_STATUS_PENDING_DELETE,
} from "@/lib/lampiran-service";
import {
  getAttachmentStorage,
  StorageNotFoundError,
  StoragePathError,
} from "@/lib/storage/index";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canReadPengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  if (!id || !id.trim()) {
    return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
  }

  const record = await prisma.lampiranPengeluaran.findUnique({
    where: { id },
    include: {
      pengeluaran: { select: { id: true } },
    },
  });

  if (
    !record ||
    !record.pengeluaran ||
    (record.status && record.status !== LAMPIRAN_STATUS_ACTIVE)
  ) {
    return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
  }

  const forceDownload = new URL(req.url).searchParams.get("download") === "1";

  try {
    const storage = getAttachmentStorage();
    const { stream, contentLength } = await storage.getObjectStream(record.storageKey);

    return buildStreamingFileResponse(stream, {
      mimeType: record.mimeType,
      originalName: record.originalName,
      contentLength: contentLength ?? record.sizeBytes,
      forceDownload,
    });
  } catch (err) {
    if (err instanceof StorageNotFoundError) {
      return NextResponse.json(
        { error: "File fisik lampiran tidak ditemukan di penyimpanan" },
        { status: 404 },
      );
    }
    if (err instanceof StoragePathError) {
      return NextResponse.json({ error: "Lampiran tidak valid" }, { status: 400 });
    }
    return NextResponse.json({ error: "Gagal mengambil file lampiran" }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  if (!id || !id.trim()) {
    return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
  }

  const result = await deleteAttachmentReliably({
    prismaClient: prisma,
    attachmentId: id,
    actorId: session.id,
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

  return NextResponse.json({
    deleted: true,
    id: result.id,
    pengeluaranId: result.pengeluaranId,
    retried: result.retried,
  });
}
