-- AlterTable
ALTER TABLE "InterviewQuestionSet"
  ADD COLUMN "focusGroup" VARCHAR(48),
  ADD COLUMN "projectId" VARCHAR(64);

-- AlterTable
ALTER TABLE "InterviewQuestion"
  ADD COLUMN "questionGroup" VARCHAR(48) NOT NULL DEFAULT 'TECHNICAL_FUNDAMENTALS',
  ADD COLUMN "followUpQuestions" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "answerGuidance" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "estimatedAnswerSeconds" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN "isBookmarked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "practicedAt" TIMESTAMP(3),
  ADD COLUMN "practiceCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "InterviewQuestionSet_userId_inputHash_idx" ON "InterviewQuestionSet"("userId", "inputHash");

-- CreateIndex
CREATE INDEX "InterviewQuestion_userId_isBookmarked_practicedAt_idx" ON "InterviewQuestion"("userId", "isBookmarked", "practicedAt");

-- CreateIndex
CREATE INDEX "InterviewQuestion_userId_category_difficulty_idx" ON "InterviewQuestion"("userId", "category", "difficulty");
