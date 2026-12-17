-- AlterTable
ALTER TABLE "brands" ADD COLUMN     "sourceLinks" TEXT[] DEFAULT ARRAY[]::TEXT[];
