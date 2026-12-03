-- CreateTable
CREATE TABLE "lampiran_pengeluaran" (
    "id" TEXT NOT NULL,
    "pengeluaranId" TEXT NOT NULL,
    "storageDriver" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lampiran_pengeluaran_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lampiran_pengeluaran_storageKey_key" ON "lampiran_pengeluaran"("storageKey");

-- CreateIndex
CREATE INDEX "lampiran_pengeluaran_pengeluaranId_idx" ON "lampiran_pengeluaran"("pengeluaranId");

-- AddForeignKey
ALTER TABLE "lampiran_pengeluaran" ADD CONSTRAINT "lampiran_pengeluaran_pengeluaranId_fkey" FOREIGN KEY ("pengeluaranId") REFERENCES "pengeluaran"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lampiran_pengeluaran" ADD CONSTRAINT "lampiran_pengeluaran_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
