-- Additive migration: tambahkan status siklus hidup penghapusan (retryable deletion) pada lampiran_pengeluaran
ALTER TABLE "lampiran_pengeluaran"
    ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN "deleteRequestedAt" TIMESTAMP(3),
    ADD COLUMN "deleteRequestedById" TEXT,
    ADD COLUMN "deleteError" TEXT,
    ADD COLUMN "deleteAttempts" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "lampiran_pengeluaran_pengeluaranId_status_idx"
    ON "lampiran_pengeluaran"("pengeluaranId", "status");

CREATE INDEX "lampiran_pengeluaran_status_idx"
    ON "lampiran_pengeluaran"("status");
