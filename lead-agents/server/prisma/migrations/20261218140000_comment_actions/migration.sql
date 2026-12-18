-- AlterTable
ALTER TABLE "social_interactions" ADD COLUMN     "likedAt" TIMESTAMP(3),
ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "removedAt" TIMESTAMP(3);
