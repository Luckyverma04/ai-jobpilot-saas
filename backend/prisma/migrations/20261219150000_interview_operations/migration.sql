CREATE TABLE "InterviewFailure" (
"userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"fingerprint" TEXT NOT NULL,
"attempts" INTEGER NOT NULL DEFAULT 1,
"failedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
PRIMARY KEY ("userId","fingerprint"));
CREATE INDEX "InterviewFailure_failedAt_idx" ON "InterviewFailure"("failedAt");
CREATE TABLE "InterviewOperation" (
"userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"token" UUID NOT NULL,
"expires" TIMESTAMP(3) NOT NULL,
"day" TEXT, "week" TEXT, "dailyMocks" INTEGER NOT NULL DEFAULT 0, "weeklyMocks" INTEGER NOT NULL DEFAULT 0,
"failures" INTEGER NOT NULL DEFAULT 0,
"failedAt" TIMESTAMP(3),
PRIMARY KEY ("userId"));
