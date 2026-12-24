-- Leads only from the brand's source links: no AI-planned web searches.
ALTER TABLE "brands" ADD COLUMN "linksOnly" BOOLEAN NOT NULL DEFAULT false;
