-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "linkedinCheckedAt" TIMESTAMP(3),
ADD COLUMN     "linkedinConfidence" TEXT,
ADD COLUMN     "linkedinHeadline" TEXT,
ADD COLUMN     "linkedinLocation" TEXT,
ADD COLUMN     "linkedinReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "linkedinUrl" TEXT;

-- CreateIndex
CREATE INDEX "leads_linkedinCheckedAt_idx" ON "leads"("linkedinCheckedAt");
