import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import {
  buildStreamingFileResponse,
  canReadPengeluaran,
  decodeLegacyNotaDataUrl,
} from "@/lib/lampiran-service";

type Params = { params: Promise<{ id: string; index: string }> };

/**
 * Endpoint streaming terautentikasi untuk membaca lampiran Base64 lama pada `Pengeluaran.notaUrls`
 * selama masa transisi tanpa membocorkan Base64 ke daftar/detail API.
 */
export async function GET(req: Request, { params }: Params) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canReadPengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id, index: rawIndex } = await params;
  if (!/^\d+$/.test(rawIndex)) {
    return NextResponse.json({ error: "Indeks lampiran tidak valid" }, { status: 400 });
  }
  const index = Number(rawIndex);

  const pengeluaran = await prisma.pengeluaran.findUnique({
    where: { id },
    select: { id: true, notaUrls: true },
  });
  if (!pengeluaran || index < 0 || index >= pengeluaran.notaUrls.length) {
    return NextResponse.json({ error: "Lampiran tidak ditemukan" }, { status: 404 });
  }

  const decoded = decodeLegacyNotaDataUrl(pengeluaran.notaUrls[index]);
  if (!decoded) {
    return NextResponse.json({ error: "Format lampiran legacy tidak valid" }, { status: 422 });
  }

  const forceDownload = new URL(req.url).searchParams.get("download") === "1";
  const stream = Readable.from(decoded.buffer);

  return buildStreamingFileResponse(stream, {
    mimeType: decoded.mimeType,
    originalName: `Nota-Lama-${index + 1}.${decoded.extension}`,
    contentLength: decoded.buffer.length,
    forceDownload,
  });
}
