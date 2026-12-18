CREATE TABLE "InterviewLearningPlan" (
  "userId" UUID PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "profileId" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "tasks" JSONB NOT NULL,
  "reminders" BOOLEAN NOT NULL DEFAULT false,
  "lastReminder" TEXT,
  "targetDate" TEXT NOT NULL,
  "timezone" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  FOREIGN KEY ("profileId","userId") REFERENCES "InterviewProfile"("id","userId") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE TABLE "InterviewPracticeAttempt" (
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "requestId" UUID NOT NULL,
  "exerciseId" TEXT NOT NULL,
  "answer" TEXT NOT NULL,
  "review" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId","requestId")
);
CREATE INDEX "InterviewPracticeAttempt_userId_exerciseId_createdAt_idx"
  ON "InterviewPracticeAttempt"("userId","exerciseId","createdAt");
