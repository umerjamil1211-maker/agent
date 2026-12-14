-- CreateTable
CREATE TABLE "source_strategy" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "websiteUrl" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "profile" JSONB,
    "topics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sources" JSONB,
    "ideas" JSONB,
    "pagesRead" JSONB,
    "applied" BOOLEAN NOT NULL DEFAULT false,
    "appliedSources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "appliedTopics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "analyzedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "source_strategy_pkey" PRIMARY KEY ("id")
);
