-- Each brand sends from its own mailboxes and WhatsApp number, with its own logo.

ALTER TABLE "brands" ADD COLUMN "logoUrl" TEXT;

-- SMTP accounts belong to a brand. Accounts saved before brands existed were MacWill's.
ALTER TABLE "smtp_accounts" ADD COLUMN "brandId" TEXT;
UPDATE "smtp_accounts" SET "brandId" = 'brand_macwill' WHERE "brandId" IS NULL;
ALTER TABLE "smtp_accounts" ALTER COLUMN "brandId" SET NOT NULL;
CREATE INDEX "smtp_accounts_brandId_position_idx" ON "smtp_accounts"("brandId", "position");
ALTER TABLE "smtp_accounts" ADD CONSTRAINT "smtp_accounts_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- WhatsApp settings: one row per brand (id = brand id). The single 'default' row was MacWill's.
UPDATE "whatsapp_settings" SET "id" = 'brand_macwill' WHERE "id" = 'default'
  AND NOT EXISTS (SELECT 1 FROM "whatsapp_settings" WHERE "id" = 'brand_macwill');
DELETE FROM "whatsapp_settings" WHERE "id" NOT IN (SELECT "id" FROM "brands");
ALTER TABLE "whatsapp_settings" ALTER COLUMN "id" DROP DEFAULT;
ALTER TABLE "whatsapp_settings" ADD CONSTRAINT "whatsapp_settings_id_fkey" FOREIGN KEY ("id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The daily WhatsApp limit is counted per brand.
ALTER TABLE "whatsapp_messages" ADD COLUMN "brandId" TEXT;
UPDATE "whatsapp_messages" m SET "brandId" = COALESCE((SELECT l."brandId" FROM "leads" l WHERE l."id" = m."leadId"), 'brand_macwill') WHERE "brandId" IS NULL;
CREATE INDEX "whatsapp_messages_brandId_createdAt_idx" ON "whatsapp_messages"("brandId", "createdAt");
