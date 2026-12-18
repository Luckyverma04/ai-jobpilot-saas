-- AlterTable
ALTER TABLE "InterviewProfile"
  ADD COLUMN "userCorrections" JSONB,
  ADD COLUMN "lastAnalyzedAt" TIMESTAMP(3);
