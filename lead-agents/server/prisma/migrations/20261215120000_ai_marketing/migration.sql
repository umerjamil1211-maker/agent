-- AI marketing: Meta (Facebook + Instagram) connection, campaigns, ad variants and content posts.
-- Nothing reaches Meta until the operator approves it.

-- CreateTable
CREATE TABLE "meta_ads_settings" (
    "id" TEXT NOT NULL,
    "adAccountId" TEXT,
    "pageId" TEXT,
    "instagramUserId" TEXT,
    "accessTokenEnc" TEXT,
    "apiVersion" TEXT NOT NULL DEFAULT 'v21.0',
    "accountName" TEXT,
    "currency" TEXT,
    "pageName" TEXT,
    "instagramUsername" TEXT,
    "lastTestedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_ads_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_campaigns" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "brief" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "dailyBudget" INTEGER NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 7,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ageMin" INTEGER NOT NULL DEFAULT 18,
    "ageMax" INTEGER NOT NULL DEFAULT 65,
    "interests" JSONB NOT NULL DEFAULT '[]',
    "landingUrl" TEXT NOT NULL,
    "strategy" JSONB NOT NULL DEFAULT '{}',
    "metaCampaignId" TEXT,
    "metaAdSetId" TEXT,
    "insights" JSONB,
    "insightsAt" TIMESTAMP(3),
    "advice" TEXT,
    "error" TEXT,
    "launchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_ads" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "primaryText" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "cta" TEXT NOT NULL DEFAULT 'LEARN_MORE',
    "imageBrief" TEXT NOT NULL DEFAULT '',
    "imageUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "metaCreativeId" TEXT,
    "metaAdId" TEXT,
    "error" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_ads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_posts" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "imageBrief" TEXT NOT NULL DEFAULT '',
    "imageUrl" TEXT,
    "link" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "externalId" TEXT,
    "error" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "marketing_campaigns_brandId_createdAt_idx" ON "marketing_campaigns"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "marketing_ads_campaignId_position_idx" ON "marketing_ads"("campaignId", "position");

-- CreateIndex
CREATE INDEX "marketing_posts_brandId_scheduledFor_idx" ON "marketing_posts"("brandId", "scheduledFor");

-- AddForeignKey
ALTER TABLE "meta_ads_settings" ADD CONSTRAINT "meta_ads_settings_id_fkey" FOREIGN KEY ("id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_campaigns" ADD CONSTRAINT "marketing_campaigns_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_ads" ADD CONSTRAINT "marketing_ads_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "marketing_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketing_posts" ADD CONSTRAINT "marketing_posts_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

