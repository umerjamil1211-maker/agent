-- Every phone and email found for a lead (up to 3 each), primary first.
ALTER TABLE "leads" ADD COLUMN "phones" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "leads" ADD COLUMN "emails" JSONB NOT NULL DEFAULT '[]';

-- Backfill from the single primary contact already stored.
UPDATE "leads" SET "phones" = jsonb_build_array(jsonb_build_object(
  'value', "phone", 'raw', COALESCE("phoneRaw", "phone"), 'sourceUrl', "phoneSourceUrl", 'sourceType', "phoneSourceType",
  'isGeneric', 'personal_phone' = ANY("missingFields")))
WHERE "phone" IS NOT NULL;
UPDATE "leads" SET "emails" = jsonb_build_array(jsonb_build_object(
  'value', "email", 'raw', "email", 'sourceUrl', "emailSourceUrl", 'sourceType', "emailSourceType",
  'isGeneric', 'personal_email' = ANY("missingFields"), 'verified', "emailVerified"))
WHERE "email" IS NOT NULL;
