-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "JobSourceType" ADD VALUE 'SMARTRECRUITERS';
ALTER TYPE "JobSourceType" ADD VALUE 'WORKABLE';
ALTER TYPE "JobSourceType" ADD VALUE 'REMOTIVE';
ALTER TYPE "JobSourceType" ADD VALUE 'ARBEITNOW';
ALTER TYPE "JobSourceType" ADD VALUE 'ADZUNA_IN';
ALTER TYPE "JobSourceType" ADD VALUE 'MANUAL_IMPORT';

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "importedById" UUID,
ADD COLUMN     "importedCompany" TEXT;

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "complimentary" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dailyOverride" INTEGER;

-- CreateTable
CREATE TABLE "CuratedBoard" (
    "userId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,

    CONSTRAINT "CuratedBoard_pkey" PRIMARY KEY ("userId","sourceId")
);

-- CreateIndex
CREATE INDEX "Job_importedById_idx" ON "Job"("importedById");

-- AddForeignKey
ALTER TABLE "CuratedBoard" ADD CONSTRAINT "CuratedBoard_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CuratedBoard" ADD CONSTRAINT "CuratedBoard_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "JobSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
