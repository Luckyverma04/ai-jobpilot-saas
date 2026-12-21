-- Phase 27: Advanced Interview Preparation (additive only)

CREATE TYPE "InterviewEventType" AS ENUM ('PHONE', 'TECHNICAL', 'BEHAVIORAL', 'SYSTEM_DESIGN', 'HR', 'OTHER');

ALTER TABLE "InterviewSession"
  ADD COLUMN "difficultyPath" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "persona" VARCHAR(24) NOT NULL DEFAULT 'neutral';

ALTER TABLE "InterviewTurn"
  ADD COLUMN "difficulty" "InterviewDifficulty";

ALTER TABLE "InterviewEvaluation"
  ADD COLUMN "starAnalysis" JSONB,
  ADD COLUMN "depthAnalysis" JSONB;

CREATE TABLE "InterviewReviewItem" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "questionId" UUID,
  "conceptKey" VARCHAR(160) NOT NULL,
  "promptText" TEXT NOT NULL,
  "topic" VARCHAR(120) NOT NULL,
  "expectedConcepts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "ease" DOUBLE PRECISION NOT NULL DEFAULT 2.5,
  "intervalDays" INTEGER NOT NULL DEFAULT 1,
  "repetitions" INTEGER NOT NULL DEFAULT 0,
  "lapses" INTEGER NOT NULL DEFAULT 0,
  "lastScore" INTEGER,
  "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastReviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "InterviewReviewItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InterviewEvent" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "applicationId" UUID,
  "jobId" UUID,
  "companyName" VARCHAR(160) NOT NULL,
  "role" VARCHAR(160) NOT NULL,
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "type" "InterviewEventType" NOT NULL DEFAULT 'TECHNICAL',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "InterviewEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "InterviewReadinessSnapshot" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "date" VARCHAR(10) NOT NULL,
  "overall" INTEGER NOT NULL,
  "byCategory" JSONB NOT NULL,
  "assessmentCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "InterviewReadinessSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InterviewReviewItem_userId_conceptKey_key" ON "InterviewReviewItem"("userId", "conceptKey");
CREATE UNIQUE INDEX "InterviewReviewItem_id_userId_key" ON "InterviewReviewItem"("id", "userId");
CREATE INDEX "InterviewReviewItem_userId_dueAt_idx" ON "InterviewReviewItem"("userId", "dueAt");
CREATE INDEX "InterviewReviewItem_questionId_userId_idx" ON "InterviewReviewItem"("questionId", "userId");

CREATE UNIQUE INDEX "InterviewEvent_id_userId_key" ON "InterviewEvent"("id", "userId");
CREATE INDEX "InterviewEvent_userId_scheduledAt_idx" ON "InterviewEvent"("userId", "scheduledAt");
CREATE INDEX "InterviewEvent_applicationId_userId_idx" ON "InterviewEvent"("applicationId", "userId");
CREATE INDEX "InterviewEvent_jobId_idx" ON "InterviewEvent"("jobId");

CREATE UNIQUE INDEX "InterviewReadinessSnapshot_userId_date_key" ON "InterviewReadinessSnapshot"("userId", "date");
CREATE INDEX "InterviewReadinessSnapshot_userId_date_idx" ON "InterviewReadinessSnapshot"("userId", "date");

ALTER TABLE "InterviewReviewItem"
  ADD CONSTRAINT "InterviewReviewItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "InterviewReviewItem_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "InterviewQuestion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InterviewEvent"
  ADD CONSTRAINT "InterviewEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "InterviewEvent_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "InterviewEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "InterviewReadinessSnapshot"
  ADD CONSTRAINT "InterviewReadinessSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
