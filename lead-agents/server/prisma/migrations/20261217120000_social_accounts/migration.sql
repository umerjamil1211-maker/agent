-- LinkedIn connection per brand, and the social inbox (comments and DMs the agent answers after approval).
CREATE TABLE "linkedin_settings" (
    "id" TEXT NOT NULL,
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "expiresAt" TIMESTAMP(3),
    "refreshExpiresAt" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "memberUrn" TEXT,
    "memberName" TEXT,
    "organizations" JSONB NOT NULL DEFAULT '[]',
    "organizationUrn" TEXT,
    "organizationName" TEXT,
    "connectedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "linkedin_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "social_interactions" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "replyTo" TEXT,
    "context" TEXT NOT NULL DEFAULT '',
    "authorName" TEXT NOT NULL,
    "authorId" TEXT,
    "text" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "intent" TEXT,
    "isLead" BOOLEAN NOT NULL DEFAULT false,
    "summary" TEXT,
    "replyText" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "replyExternalId" TEXT,
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "social_interactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_interactions_platform_externalId_key" ON "social_interactions"("platform", "externalId");
CREATE INDEX "social_interactions_brandId_status_receivedAt_idx" ON "social_interactions"("brandId", "status", "receivedAt");

ALTER TABLE "linkedin_settings" ADD CONSTRAINT "linkedin_settings_id_fkey" FOREIGN KEY ("id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "social_interactions" ADD CONSTRAINT "social_interactions_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
