-- Read brand mailboxes over IMAP: emails land in the inbox with a reply draft.
ALTER TABLE "smtp_accounts" ADD COLUMN "readInbox" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "smtp_accounts" ADD COLUMN "imapHost" TEXT;
ALTER TABLE "smtp_accounts" ADD COLUMN "imapPort" INTEGER NOT NULL DEFAULT 993;
ALTER TABLE "smtp_accounts" ADD COLUMN "imapLastUid" INTEGER;
ALTER TABLE "smtp_accounts" ADD COLUMN "imapUidValidity" TEXT;
ALTER TABLE "smtp_accounts" ADD COLUMN "imapCheckedAt" TIMESTAMP(3);
ALTER TABLE "smtp_accounts" ADD COLUMN "imapError" TEXT;

ALTER TABLE "social_interactions" ADD COLUMN "mailboxId" TEXT;
ALTER TABLE "social_interactions" ADD COLUMN "subject" TEXT;
ALTER TABLE "social_interactions" ADD CONSTRAINT "social_interactions_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "smtp_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
