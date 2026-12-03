// app/api/peminjaman/[id]/kembali/route.ts
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import { isLoanLate } from "@/helpers/peminjaman";

type Params = { params: Promise<{ id: string }> };

export async function POST(_: Request, { params }: Params) {
  const { session, error } = await checkApiAuth();
  if (error) return error;
  if (session.role !== "ADMIN" && session.role !== "TEKNISI") {
    return NextResponse.json({ error: "Forbidden: Hanya teknisi atau admin yang dapat memproses pengembalian" }, { status: 403 });
  }

  const { id } = await params;
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    // Pembaruan bersyarat memastikan hanya satu transaksi yang dapat menyelesaikan peminjaman aktif.
    const claimed = await tx.peminjaman.updateMany({
      where: { id, status: "AKTIF" },
      data: { status: "SELESAI", tanggalKembali: now },
    });

    if (claimed.count === 0) {
      const existing = await tx.peminjaman.findUnique({ where: { id } });
      if (!existing) {
        return { error: "Peminjaman tidak valid", status: 400 };
      }
      return {
        error: "Peminjaman sudah dikembalikan sebelumnya. Muat ulang data sebelum mencoba lagi.",
        status: 409,
      };
    }

    const peminjaman = await tx.peminjaman.findUniqueOrThrow({ where: { id } });

    // Evaluasi keterlambatan memakai status AKTIF sebelum transisi; hasil persisten disimpan ke kolom terlambat.
    const wasLate = isLoanLate({ ...peminjaman, status: "AKTIF" }, now);
    const updated = wasLate !== peminjaman.terlambat
      ? await tx.peminjaman.update({
          where: { id },
          data: { terlambat: wasLate },
        })
      : peminjaman;

    const barang = await tx.barang.findUnique({ where: { id: peminjaman.barangId } });

    if (barang && barang.deletedAt === null) {
      await tx.barang.updateMany({
        where: { id: peminjaman.barangId, deletedAt: null },
        data: { status: "TERSEDIA" },
      });
    }

    await tx.logAktivitas.create({
      data: {
        aksi: "UPDATE",
        entitas: "PEMINJAMAN",
        entitasId: peminjaman.id,
        detail: `Pengembalian barang ${barang?.label || barang?.labelAset || barang?.merek || "barang"} dari ${peminjaman.namaPeminjam}`,
        userId: session.id,
      },
    });

    return { peminjaman: updated };
  });

  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result.peminjaman);
}
