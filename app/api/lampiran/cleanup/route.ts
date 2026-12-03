import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import {
  canMutatePengeluaran,
  retryPendingAttachmentDeletions,
} from "@/lib/lampiran-service";

export async function POST(req: Request) {
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canMutatePengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let limit = 50;
  let staleAfterMs = 60_000;

  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const body = (await req.json()) as { limit?: unknown; staleAfterMs?: unknown };
      if (typeof body.limit === "number" && Number.isInteger(body.limit)) {
        limit = Math.min(Math.max(body.limit, 1), 200);
      }
      if (typeof body.staleAfterMs === "number" && Number.isInteger(body.staleAfterMs) && body.staleAfterMs >= 0) {
        staleAfterMs = Math.min(body.staleAfterMs, 86_400_000);
      }
    } catch {
      return NextResponse.json({ error: "Body permintaan harus berupa JSON valid" }, { status: 400 });
    }
  }

  try {
    const summary = await retryPendingAttachmentDeletions({
      prismaClient: prisma,
      limit,
      staleAfterMs,
    });
    return NextResponse.json(summary);
  } catch {
    return NextResponse.json(
      { error: "Gagal menjalankan pembersihan ulang lampiran" },
      { status: 500 },
    );
  }
}
