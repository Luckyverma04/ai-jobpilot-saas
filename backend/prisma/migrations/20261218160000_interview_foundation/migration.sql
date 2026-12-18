-- CreateEnum
CREATE TYPE "InterviewSessionStatus" AS ENUM ('CREATED', 'IN_PROGRESS', 'PAUSED', 'COMPLETED', 'ABANDONED', 'FAILED');

-- CreateEnum
CREATE TYPE "InterviewQuestionCategory" AS ENUM ('RESUME', 'PROJECT', 'TECHNICAL', 'BEHAVIORAL', 'HR', 'SYSTEM_DESIGN', 'CODING', 'SITUATIONAL', 'JOB_SPECIFIC');

-- CreateEnum
CREATE TYPE "InterviewDifficulty" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED');

-- CreateEnum
CREATE TYPE "InterviewLanguage" AS ENUM ('ENGLISH', 'HINDI', 'HINGLISH');

-- CreateEnum
CREATE TYPE "InterviewType" AS ENUM ('TECHNICAL', 'HR', 'BEHAVIORAL', 'PROJECT_BASED', 'MIXED', 'SYSTEM_DESIGN', 'RESUME_BASED', 'JOB_SPECIFIC');

-- CreateEnum
CREATE TYPE "InterviewGenerationMode" AS ENUM ('DETERMINISTIC', 'AI_BATCHED', 'MANUAL');

-- CreateTable
CREATE TABLE "InterviewProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "resumeId" UUID,
    "resumeVersionId" UUID,
    "targetRole" VARCHAR(120) NOT NULL,
    "preferredLanguage" "InterviewLanguage" NOT NULL DEFAULT 'ENGLISH',
    "preferredDifficulty" "InterviewDifficulty" NOT NULL DEFAULT 'INTERMEDIATE',
    "experienceLevel" "ExperienceLevel",
    "sourceInputHash" VARCHAR(64) NOT NULL,
    "analysisVersion" INTEGER NOT NULL DEFAULT 1,
    "structuredProfile" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewQuestionSet" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "interviewProfileId" UUID,
    "jobId" UUID,
    "resumeId" UUID,
    "resumeVersionId" UUID,
    "title" VARCHAR(180) NOT NULL,
    "category" "InterviewQuestionCategory" NOT NULL,
    "difficulty" "InterviewDifficulty" NOT NULL,
    "generationMode" "InterviewGenerationMode" NOT NULL DEFAULT 'DETERMINISTIC',
    "inputHash" VARCHAR(64) NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewQuestionSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewQuestion" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "questionSetId" UUID NOT NULL,
    "questionText" TEXT NOT NULL,
    "category" "InterviewQuestionCategory" NOT NULL,
    "topic" VARCHAR(120) NOT NULL,
    "difficulty" "InterviewDifficulty" NOT NULL,
    "expectedConcepts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evidenceReferences" JSONB,
    "questionOrder" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "questionSetId" UUID,
    "interviewProfileId" UUID,
    "status" "InterviewSessionStatus" NOT NULL DEFAULT 'CREATED',
    "interviewType" "InterviewType" NOT NULL DEFAULT 'MIXED',
    "language" "InterviewLanguage" NOT NULL DEFAULT 'ENGLISH',
    "difficulty" "InterviewDifficulty" NOT NULL DEFAULT 'INTERMEDIATE',
    "currentQuestionPosition" INTEGER NOT NULL DEFAULT 0,
    "sessionVersion" INTEGER NOT NULL DEFAULT 1,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewTurn" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "interviewSessionId" UUID NOT NULL,
    "questionId" UUID,
    "turnNumber" INTEGER NOT NULL,
    "candidateAnswer" TEXT,
    "submissionIdempotencyKey" VARCHAR(128),
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewTurn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InterviewProfile_id_userId_key" ON "InterviewProfile"("id", "userId");
CREATE INDEX "InterviewProfile_userId_updatedAt_idx" ON "InterviewProfile"("userId", "updatedAt");
CREATE INDEX "InterviewProfile_userId_sourceInputHash_idx" ON "InterviewProfile"("userId", "sourceInputHash");
CREATE INDEX "InterviewProfile_resumeId_userId_idx" ON "InterviewProfile"("resumeId", "userId");
CREATE INDEX "InterviewProfile_resumeVersionId_resumeId_userId_idx" ON "InterviewProfile"("resumeVersionId", "resumeId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewQuestionSet_id_userId_key" ON "InterviewQuestionSet"("id", "userId");
CREATE INDEX "InterviewQuestionSet_userId_createdAt_idx" ON "InterviewQuestionSet"("userId", "createdAt");
CREATE INDEX "InterviewQuestionSet_interviewProfileId_userId_idx" ON "InterviewQuestionSet"("interviewProfileId", "userId");
CREATE INDEX "InterviewQuestionSet_jobId_idx" ON "InterviewQuestionSet"("jobId");
CREATE INDEX "InterviewQuestionSet_resumeId_userId_idx" ON "InterviewQuestionSet"("resumeId", "userId");
CREATE INDEX "InterviewQuestionSet_resumeVersionId_resumeId_userId_idx" ON "InterviewQuestionSet"("resumeVersionId", "resumeId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewQuestion_id_userId_key" ON "InterviewQuestion"("id", "userId");
CREATE UNIQUE INDEX "InterviewQuestion_questionSetId_questionOrder_key" ON "InterviewQuestion"("questionSetId", "questionOrder");
CREATE INDEX "InterviewQuestion_userId_questionSetId_idx" ON "InterviewQuestion"("userId", "questionSetId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewSession_id_userId_key" ON "InterviewSession"("id", "userId");
CREATE INDEX "InterviewSession_userId_status_updatedAt_idx" ON "InterviewSession"("userId", "status", "updatedAt");
CREATE INDEX "InterviewSession_userId_createdAt_idx" ON "InterviewSession"("userId", "createdAt");
CREATE INDEX "InterviewSession_interviewProfileId_userId_idx" ON "InterviewSession"("interviewProfileId", "userId");
CREATE INDEX "InterviewSession_questionSetId_userId_idx" ON "InterviewSession"("questionSetId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewTurn_id_userId_key" ON "InterviewTurn"("id", "userId");
CREATE UNIQUE INDEX "InterviewTurn_interviewSessionId_turnNumber_key" ON "InterviewTurn"("interviewSessionId", "turnNumber");
CREATE UNIQUE INDEX "InterviewTurn_interviewSessionId_submissionIdempotencyKey_key" ON "InterviewTurn"("interviewSessionId", "submissionIdempotencyKey");
CREATE INDEX "InterviewTurn_userId_interviewSessionId_idx" ON "InterviewTurn"("userId", "interviewSessionId");
CREATE INDEX "InterviewTurn_questionId_userId_idx" ON "InterviewTurn"("questionId", "userId");

-- AddForeignKey
ALTER TABLE "InterviewProfile" ADD CONSTRAINT "InterviewProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewProfile" ADD CONSTRAINT "InterviewProfile_resumeId_userId_fkey" FOREIGN KEY ("resumeId", "userId") REFERENCES "Resume"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "InterviewProfile" ADD CONSTRAINT "InterviewProfile_resumeVersionId_resumeId_userId_fkey" FOREIGN KEY ("resumeVersionId", "resumeId", "userId") REFERENCES "ResumeVersion"("id", "resumeId", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewQuestionSet" ADD CONSTRAINT "InterviewQuestionSet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewQuestionSet" ADD CONSTRAINT "InterviewQuestionSet_interviewProfileId_userId_fkey" FOREIGN KEY ("interviewProfileId", "userId") REFERENCES "InterviewProfile"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "InterviewQuestionSet" ADD CONSTRAINT "InterviewQuestionSet_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InterviewQuestionSet" ADD CONSTRAINT "InterviewQuestionSet_resumeId_userId_fkey" FOREIGN KEY ("resumeId", "userId") REFERENCES "Resume"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "InterviewQuestionSet" ADD CONSTRAINT "InterviewQuestionSet_resumeVersionId_resumeId_userId_fkey" FOREIGN KEY ("resumeVersionId", "resumeId", "userId") REFERENCES "ResumeVersion"("id", "resumeId", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewQuestion" ADD CONSTRAINT "InterviewQuestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewQuestion" ADD CONSTRAINT "InterviewQuestion_questionSetId_userId_fkey" FOREIGN KEY ("questionSetId", "userId") REFERENCES "InterviewQuestionSet"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewSession" ADD CONSTRAINT "InterviewSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewSession" ADD CONSTRAINT "InterviewSession_questionSetId_userId_fkey" FOREIGN KEY ("questionSetId", "userId") REFERENCES "InterviewQuestionSet"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "InterviewSession" ADD CONSTRAINT "InterviewSession_interviewProfileId_userId_fkey" FOREIGN KEY ("interviewProfileId", "userId") REFERENCES "InterviewProfile"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewTurn" ADD CONSTRAINT "InterviewTurn_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewTurn" ADD CONSTRAINT "InterviewTurn_interviewSessionId_userId_fkey" FOREIGN KEY ("interviewSessionId", "userId") REFERENCES "InterviewSession"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InterviewTurn" ADD CONSTRAINT "InterviewTurn_questionId_userId_fkey" FOREIGN KEY ("questionId", "userId") REFERENCES "InterviewQuestion"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
