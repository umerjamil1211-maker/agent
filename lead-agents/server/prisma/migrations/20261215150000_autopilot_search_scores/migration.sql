-- Autopilot: a brand's lead hunt starts by itself on the days and hour the operator chose.
-- It only finds and drafts; every email still waits for approval in the review queue.
ALTER TABLE "brands" ADD COLUMN "autoRun" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "brands" ADD COLUMN "autoRunDays" INTEGER[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::INTEGER[];
ALTER TABLE "brands" ADD COLUMN "autoRunHour" INTEGER NOT NULL DEFAULT 9;
ALTER TABLE "brands" ADD COLUMN "autoRunLeads" INTEGER NOT NULL DEFAULT 20;
ALTER TABLE "brands" ADD COLUMN "lastAutoRunAt" TIMESTAMP(3);

-- The planned web search that found each web lead, so every search can be scored.
ALTER TABLE "leads" ADD COLUMN "sourceQuery" TEXT;
CREATE INDEX "leads_brandId_sourceQuery_idx" ON "leads"("brandId", "sourceQuery");
