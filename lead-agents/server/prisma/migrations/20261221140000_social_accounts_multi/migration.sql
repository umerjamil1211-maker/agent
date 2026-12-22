-- Several social accounts per brand, each with its own limits and health.
CREATE TABLE "social_accounts" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "pageId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "available" BOOLEAN NOT NULL DEFAULT true,
    "health" TEXT NOT NULL DEFAULT 'ok',
    "healthReason" TEXT,
    "pausedAt" TIMESTAMP(3),
    "dailyLimit" INTEGER NOT NULL DEFAULT 10,
    "minGapMinutes" INTEGER NOT NULL DEFAULT 20,
    "lastActionAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_accounts_brandId_platform_externalId_key" ON "social_accounts"("brandId", "platform", "externalId");
CREATE INDEX "social_accounts_brandId_idx" ON "social_accounts"("brandId");
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "marketing_posts" ADD COLUMN "accountId" TEXT;
ALTER TABLE "marketing_posts" ADD CONSTRAINT "marketing_posts_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "social_interactions" ADD COLUMN "accountId" TEXT;
ALTER TABLE "social_interactions" ADD CONSTRAINT "social_interactions_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
