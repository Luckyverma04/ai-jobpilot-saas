-- CreateEnum
CREATE TYPE "InterviewEvaluationMode" AS ENUM ('LIMITED_DETERMINISTIC', 'AI_ASSISTED');

-- CreateEnum
CREATE TYPE "InterviewRubricType" AS ENUM ('TECHNICAL', 'PROJECT', 'BEHAVIORAL', 'HR', 'CODING', 'SYSTEM_DESIGN');

-- CreateTable
CREATE TABLE "InterviewEvaluation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "interviewSessionId" UUID,
    "interviewTurnId" UUID,
    "questionId" UUID,
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "questionText" TEXT NOT NULL,
    "answerSnapshot" TEXT NOT NULL,
    "rubricType" "InterviewRubricType" NOT NULL DEFAULT 'TECHNICAL',
    "evaluationMode" "InterviewEvaluationMode" NOT NULL DEFAULT 'LIMITED_DETERMINISTIC',
    "score" INTEGER NOT NULL,
    "dimensionScores" JSONB NOT NULL,
    "strengths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "missingConcepts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "incorrectClaims" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "suggestedImprovements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deductionReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "improvedAnswer" TEXT NOT NULL,
    "followUpQuestions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recommendedResources" JSONB NOT NULL DEFAULT '[]',
    "isUncertain" BOOLEAN NOT NULL DEFAULT false,
    "uncertaintyNote" TEXT,
    "aiVendor" VARCHAR(32),
    "aiModel" VARCHAR(120),
    "creditCharged" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" VARCHAR(128),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InterviewEvaluation_userId_interviewTurnId_attemptNumber_idx" ON "InterviewEvaluation"("userId", "interviewTurnId", "attemptNumber");

-- CreateIndex
CREATE INDEX "InterviewEvaluation_userId_interviewSessionId_createdAt_idx" ON "InterviewEvaluation"("userId", "interviewSessionId", "createdAt");

-- CreateIndex
CREATE INDEX "InterviewEvaluation_userId_questionId_createdAt_idx" ON "InterviewEvaluation"("userId", "questionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewEvaluation_id_userId_key" ON "InterviewEvaluation"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewEvaluation_userId_idempotencyKey_key" ON "InterviewEvaluation"("userId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "InterviewEvaluation" ADD CONSTRAINT "InterviewEvaluation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewEvaluation" ADD CONSTRAINT "InterviewEvaluation_interviewSessionId_userId_fkey" FOREIGN KEY ("interviewSessionId", "userId") REFERENCES "InterviewSession"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewEvaluation" ADD CONSTRAINT "InterviewEvaluation_interviewTurnId_userId_fkey" FOREIGN KEY ("interviewTurnId", "userId") REFERENCES "InterviewTurn"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "InterviewEvaluation" ADD CONSTRAINT "InterviewEvaluation_questionId_userId_fkey" FOREIGN KEY ("questionId", "userId") REFERENCES "InterviewQuestion"("id", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;
