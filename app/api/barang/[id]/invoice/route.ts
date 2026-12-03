// app/api/barang/[id]/invoice/route.ts
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkApiAuth } from "@/lib/auth";
import { publicUserSelect } from "@/lib/public-user";
import {
  canReadPengeluaran,
  lampiranActiveInclude,
  serializePengeluaranResponse,
} from "@/lib/lampiran-service";

type Params = { params: Promise<{ id: string }> };

/**
 * GET /api/barang/:id/invoice
 *
 * Mengambil Pengeluaran yang terhubung dengan aset ini via KelompokPembelian.
 * Fallback: ekstrak kodePembelian dari label (mendukung format lama dan baru).
 * Seluruh lampiran dikembalikan sebagai metadata aman (tanpa Base64).
 */
export async function GET(_: Request, { params }: Params) {
  const { id } = await params;
  const { session, error: authError } = await checkApiAuth();
  if (authError) return authError;
  if (!canReadPengeluaran(session.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const barang = await prisma.barang.findUnique({
    where: { id },
    include: {
      kategori: true,
      ruangan: true,
      kelompokPembelian: {
        include: {
          pengeluaran: {
            include: {
              user: { select: publicUserSelect },
              lampiran: lampiranActiveInclude,
            },
          },
        },
      },
    },
  });
  if (!barang) return NextResponse.json({ error: "Barang tidak ditemukan" }, { status: 404 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawPengeluarans: any[] = [];

  if (barang.kelompokPembelian && barang.kelompokPembelian.pengeluaran.length > 0) {
    rawPengeluarans = barang.kelompokPembelian.pengeluaran;
  } else if (barang.label) {
    const { extractPurchaseCodeFromAssetLabel } = await import("@/lib/purchase-code");
    const kodePembelian = extractPurchaseCodeFromAssetLabel(barang.label);
    if (kodePembelian) {
      rawPengeluarans = await prisma.pengeluaran.findMany({
        where: { kodePembelian },
        include: {
          user: { select: publicUserSelect },
          lampiran: lampiranActiveInclude,
        },
      });
    }
  }

  const pengeluarans = rawPengeluarans.map((p) => serializePengeluaranResponse(p));
  const safeBarang = barang.kelompokPembelian
    ? {
        ...barang,
        kelompokPembelian: {
          ...barang.kelompokPembelian,
          pengeluaran: barang.kelompokPembelian.pengeluaran.map((p) =>
            serializePengeluaranResponse(p),
          ),
        },
      }
    : barang;

  return NextResponse.json({
    barang: safeBarang,
    pengeluaran: pengeluarans.length > 0 ? pengeluarans[0] : null,
    pengeluarans,
  });
}
