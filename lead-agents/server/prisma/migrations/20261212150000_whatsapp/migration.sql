-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "whatsappSentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "whatsapp_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "phoneNumberId" TEXT,
    "businessAccountId" TEXT,
    "accessTokenEnc" TEXT,
    "apiVersion" TEXT NOT NULL DEFAULT 'v21.0',
    "templateName" TEXT,
    "templateLanguage" TEXT NOT NULL DEFAULT 'en',
    "bodyParams" TEXT[] DEFAULT ARRAY['firstName', 'paperTitle']::TEXT[],
    "dailyLimit" INTEGER NOT NULL DEFAULT 250,
    "displayPhone" TEXT,
    "verifiedName" TEXT,
    "lastTestedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_messages" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "draftId" TEXT,
    "to" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "waMessageId" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_messages_createdAt_idx" ON "whatsapp_messages"("createdAt");

-- CreateIndex
CREATE INDEX "whatsapp_messages_leadId_idx" ON "whatsapp_messages"("leadId");

-- AddForeignKey
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

