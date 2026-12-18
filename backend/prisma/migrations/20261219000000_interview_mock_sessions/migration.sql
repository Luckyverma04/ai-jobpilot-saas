-- AlterTable
ALTER TABLE "InterviewSession"
  ADD COLUMN "resumeId" UUID,
  ADD COLUMN "jobId" UUID,
  ADD COLUMN "targetRole" VARCHAR(120) NOT NULL DEFAULT 'Software Engineer',
  ADD COLUMN "companyName" VARCHAR(160),
  ADD COLUMN "targetQuestionCount" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN "durationMinutes" INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN "summaryFeedback" TEXT;

-- AlterTable
ALTER TABLE "InterviewTurn"
  ADD COLUMN "turnKind" VARCHAR(24) NOT NULL DEFAULT 'PRIMARY',
  ADD COLUMN "promptText" TEXT,
  ADD COLUMN "topic" VARCHAR(120),
  ADD COLUMN "expectedConcepts" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "isSkipped" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "feedbackSummary" TEXT;

-- CreateIndex
CREATE INDEX "InterviewSession_resumeId_userId_idx" ON "InterviewSession"("resumeId", "userId");

-- CreateIndex
CREATE INDEX "InterviewSession_jobId_idx" ON "InterviewSession"("jobId");

-- AddForeignKey
ALTER TABLE "InterviewSession" ADD CONSTRAINT "InterviewSession_resumeId_userId_fkey" FOREIGN KEY ("resumeId", "userId") REFERENCES "Resume"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewSession" ADD CONSTRAINT "InterviewSession_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
