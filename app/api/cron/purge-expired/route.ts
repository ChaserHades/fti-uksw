import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { retryPendingAttachmentDeletions } from "@/lib/lampiran-service";

export async function GET(req: Request) {
  try {
    const authHeader = req.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);

    const expiredBarang = await prisma.barang.findMany({
      where: {
        deletedAt: {
          lt: sixDaysAgo
        }
      },
      select: {
        id: true,
        label: true,
        namaBarang: true
      }
    });

    const results = [];

    for (const barang of expiredBarang) {
      // Explicit history relation check
      const historyCount = await prisma.peminjaman.count({
        where: { barangId: barang.id }
      });

      if (historyCount > 0) {
        results.push({
          id: barang.id,
          status: "skipped",
          reason: "Has Peminjaman history"
        });
        continue;
      }

      try {
        await prisma.barang.delete({
          where: { id: barang.id }
        });
        results.push({
          id: barang.id,
          status: "purged"
        });
      } catch (err: unknown) {
        results.push({
          id: barang.id,
          status: "error",
          error: err instanceof Error ? err.message : "Unknown error"
        });
      }
    }

    let attachmentCleanup = null;
    try {
      attachmentCleanup = await retryPendingAttachmentDeletions({
        prismaClient: prisma,
      });
    } catch {
      attachmentCleanup = {
        scanned: 0,
        deleted: 0,
        failed: 0,
        skipped: 0,
        error: "ATTACHMENT_CLEANUP_FAILED",
      };
    }

    return NextResponse.json({
      message: "Purge completed",
      totalProcessed: expiredBarang.length,
      results,
      attachmentCleanup,
    });

  } catch (error: unknown) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 },
    );
  }
}
