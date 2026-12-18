-- AlterTable
ALTER TABLE "meta_ads_settings" ADD COLUMN     "connectedVia" TEXT,
ADD COLUMN     "connectedName" TEXT,
ADD COLUMN     "connectedAt" TIMESTAMP(3),
ADD COLUMN     "tokenExpiresAt" TIMESTAMP(3),
ADD COLUMN     "pages" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "adAccounts" JSONB NOT NULL DEFAULT '[]';
