CREATE TABLE "no_contact_authors" (
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "no_contact_authors_pkey" PRIMARY KEY ("key")
);
