-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'NEEDS_CONTACT', 'QUALIFIED', 'REJECTED', 'CONTACTED');

-- CreateEnum
CREATE TYPE "ContactSourceType" AS ENUM ('ARTICLE', 'PUBMED', 'ORCID', 'FACULTY_PAGE', 'DEPT_DIRECTORY', 'LAB_PAGE');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('RUNNING', 'PAUSED', 'STOPPED', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "RunMode" AS ENUM ('LIVE', 'DEMO');

-- CreateEnum
CREATE TYPE "DraftStatus" AS ENUM ('GENERATING', 'PENDING_REVIEW', 'SENT', 'REJECTED', 'FAILED');

-- CreateTable
CREATE TABLE "runs" (
    "id" TEXT NOT NULL,
    "mode" "RunMode" NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'RUNNING',
    "params" JSONB NOT NULL,
    "stats" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "nameNormalized" TEXT NOT NULL,
    "institution" TEXT,
    "institutionDomain" TEXT,
    "country" TEXT,
    "orcid" TEXT,
    "openalexId" TEXT,
    "paperTitle" TEXT NOT NULL,
    "doi" TEXT,
    "journal" TEXT,
    "publishedAt" TIMESTAMP(3),
    "pmid" TEXT,
    "discoverySource" TEXT NOT NULL,
    "isBookAuthor" BOOLEAN NOT NULL DEFAULT false,
    "email" TEXT,
    "emailSourceUrl" TEXT,
    "emailSourceType" "ContactSourceType",
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "emailObfuscated" BOOLEAN NOT NULL DEFAULT false,
    "phone" TEXT,
    "phoneRaw" TEXT,
    "phoneSourceUrl" TEXT,
    "phoneSourceType" "ContactSourceType",
    "isGeneric" BOOLEAN NOT NULL DEFAULT false,
    "domainMismatch" BOOLEAN NOT NULL DEFAULT false,
    "missingFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phoneOptIn" BOOLEAN NOT NULL DEFAULT false,
    "repliedAt" TIMESTAMP(3),
    "relevantServices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fitScore" INTEGER,
    "reasoning" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "sources" JSONB NOT NULL DEFAULT '[]',
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "statusReason" TEXT,
    "enrichAttempts" INTEGER NOT NULL DEFAULT 1,
    "contactedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drafts" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "services" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "DraftStatus" NOT NULL DEFAULT 'GENERATING',
    "reviewNote" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_events" (
    "id" BIGSERIAL NOT NULL,
    "runId" TEXT,
    "agent" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT NOT NULL,
    "leadId" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_cache" (
    "key" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "finalUrl" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "contentType" TEXT,
    "body" TEXT NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "page_cache_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "suppressions" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "domain" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leads_email_idx" ON "leads"("email");

-- CreateIndex
CREATE INDEX "leads_phone_idx" ON "leads"("phone");

-- CreateIndex
CREATE INDEX "leads_orcid_idx" ON "leads"("orcid");

-- CreateIndex
CREATE INDEX "leads_openalexId_idx" ON "leads"("openalexId");

-- CreateIndex
CREATE INDEX "leads_doi_idx" ON "leads"("doi");

-- CreateIndex
CREATE INDEX "leads_status_idx" ON "leads"("status");

-- CreateIndex
CREATE INDEX "leads_nameNormalized_idx" ON "leads"("nameNormalized");

-- CreateIndex
CREATE INDEX "drafts_status_idx" ON "drafts"("status");

-- CreateIndex
CREATE INDEX "agent_events_runId_idx" ON "agent_events"("runId");

-- CreateIndex
CREATE INDEX "agent_events_agent_idx" ON "agent_events"("agent");

-- CreateIndex
CREATE INDEX "agent_events_createdAt_idx" ON "agent_events"("createdAt");

-- CreateIndex
CREATE INDEX "page_cache_fetchedAt_idx" ON "page_cache"("fetchedAt");

-- CreateIndex
CREATE UNIQUE INDEX "suppressions_email_key" ON "suppressions"("email");

-- CreateIndex
CREATE UNIQUE INDEX "suppressions_domain_key" ON "suppressions"("domain");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_events" ADD CONSTRAINT "agent_events_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
