-- Categories and brands: every lead, run and agent event belongs to one brand.

CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT NOT NULL DEFAULT 'folder',
    "color" TEXT NOT NULL DEFAULT 'emerald',
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "categories_slug_key" ON "categories"("slug");

CREATE TABLE "brands" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "websiteUrl" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT NOT NULL DEFAULT 'emerald',
    "engine" TEXT NOT NULL DEFAULT 'web',
    "services" JSONB NOT NULL DEFAULT '[]',
    "senderName" TEXT,
    "address" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "brands_slug_key" ON "brands"("slug");
CREATE INDEX "brands_categoryId_idx" ON "brands"("categoryId");
ALTER TABLE "brands" ADD CONSTRAINT "brands_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Starting categories; the publishing business that existed before is its first brand.
INSERT INTO "categories" ("id", "name", "slug", "description", "icon", "color", "position", "updatedAt") VALUES
  ('cat_publishing', 'Publishing', 'publishing', 'Book, journal and research publishing services', 'book-open', 'emerald', 0, CURRENT_TIMESTAMP),
  ('cat_it', 'IT & web development', 'it-web-development', 'Websites, apps, software and IT services', 'code', 'sky', 1, CURRENT_TIMESTAMP),
  ('cat_visa', 'Visa & immigration', 'visa-immigration', 'Visa, immigration and study-abroad services', 'plane', 'violet', 2, CURRENT_TIMESTAMP),
  ('cat_trade', 'Trade', 'trade', 'Import, export, sourcing and trading', 'ship', 'amber', 3, CURRENT_TIMESTAMP);

INSERT INTO "brands" ("id", "categoryId", "name", "slug", "websiteUrl", "description", "color", "engine", "services", "senderName", "position", "updatedAt") VALUES
  ('brand_macwill', 'cat_publishing', 'MacWill Publishers', 'macwill-publishers', 'https://macwillpublishers.com',
   'Research publishing, editing and translation for academic authors', 'emerald', 'papers',
   '[{"key":"research_publishing","name":"Research publishing support"},{"key":"book_publishing","name":"Book publishing"},{"key":"translation","name":"Translation"},{"key":"writing_editing","name":"Writing & editing"},{"key":"journal_selection","name":"Journal selection"},{"key":"scientific_editing","name":"Scientific editing"},{"key":"article_promotion","name":"Article promotion"},{"key":"post_publication_support","name":"Post-publication support"}]',
   'The MacWill Publishers team', 0, CURRENT_TIMESTAMP);

-- Runs, leads and events
ALTER TABLE "runs" ADD COLUMN "brandId" TEXT;
ALTER TABLE "leads" ADD COLUMN "brandId" TEXT,
  ADD COLUMN "leadType" TEXT NOT NULL DEFAULT 'author',
  ADD COLUMN "website" TEXT,
  ADD COLUMN "jobTitle" TEXT;
ALTER TABLE "agent_events" ADD COLUMN "brandId" TEXT;

UPDATE "runs" SET "brandId" = 'brand_macwill';
UPDATE "leads" SET "brandId" = 'brand_macwill';
UPDATE "agent_events" SET "brandId" = 'brand_macwill' WHERE "runId" IS NOT NULL OR "leadId" IS NOT NULL OR "type" LIKE 'strategy_%';

CREATE INDEX "runs_brandId_idx" ON "runs"("brandId");
CREATE INDEX "leads_brandId_idx" ON "leads"("brandId");
CREATE INDEX "agent_events_brandId_idx" ON "agent_events"("brandId");
ALTER TABLE "runs" ADD CONSTRAINT "runs_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The Source strategist plans per brand (row id = brand id) and can plan web searches.
ALTER TABLE "source_strategy" ADD COLUMN "engine" TEXT,
  ADD COLUMN "queries" JSONB,
  ADD COLUMN "appliedQueries" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "source_strategy" SET "id" = 'brand_macwill', "engine" = 'papers' WHERE "id" = 'default';
