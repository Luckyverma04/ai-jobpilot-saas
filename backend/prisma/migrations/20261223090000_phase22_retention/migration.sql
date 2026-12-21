-- Phase 22: discovery feedback, saved searches, digests, deadlines and tracker fields. Additive only.
CREATE TYPE "JobFeedbackKind" AS ENUM ('INTERESTED', 'NOT_INTERESTED');
CREATE TYPE "SavedSearchFrequency" AS ENUM ('NONE', 'DAILY', 'WEEKLY');

ALTER TABLE "Job" ADD COLUMN "applicationDeadline" TIMESTAMP(3);
ALTER TABLE "Job" ADD COLUMN "deadlineSource" TEXT;
CREATE INDEX "Job_applicationDeadline_idx" ON "Job"("applicationDeadline");
CREATE INDEX "Job_createdAt_idx" ON "Job"("createdAt");

ALTER TABLE "SavedJob" ADD COLUMN "deadlineRemindedAt" TIMESTAMP(3);

ALTER TABLE "Application" ADD COLUMN "notes" TEXT;
ALTER TABLE "Application" ADD COLUMN "nextFollowUpAt" TIMESTAMP(3);
ALTER TABLE "Application" ADD COLUMN "interviewAt" TIMESTAMP(3);
ALTER TABLE "Application" ADD COLUMN "stageUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Application" ADD COLUMN "followUpNotifiedAt" TIMESTAMP(3);
CREATE INDEX "Application_userId_nextFollowUpAt_idx" ON "Application"("userId", "nextFollowUpAt");
CREATE INDEX "Application_userId_interviewAt_idx" ON "Application"("userId", "interviewAt");

CREATE TABLE "JobFeedback" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "kind" "JobFeedbackKind" NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobFeedback_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "JobFeedback_userId_jobId_key" ON "JobFeedback"("userId", "jobId");
CREATE INDEX "JobFeedback_userId_kind_idx" ON "JobFeedback"("userId", "kind");
CREATE INDEX "JobFeedback_jobId_idx" ON "JobFeedback"("jobId");
ALTER TABLE "JobFeedback" ADD CONSTRAINT "JobFeedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobFeedback" ADD CONSTRAINT "JobFeedback_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "HiddenCompany" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "companyKey" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HiddenCompany_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "HiddenCompany_userId_companyKey_key" ON "HiddenCompany"("userId", "companyKey");
ALTER TABLE "HiddenCompany" ADD CONSTRAINT "HiddenCompany_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SavedSearch" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "query" JSONB NOT NULL,
  "frequency" "SavedSearchFrequency" NOT NULL DEFAULT 'NONE',
  "lastRunAt" TIMESTAMP(3),
  "lastNotifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SavedSearch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SavedSearch_userId_idx" ON "SavedSearch"("userId");
CREATE INDEX "SavedSearch_frequency_lastRunAt_idx" ON "SavedSearch"("frequency", "lastRunAt");
ALTER TABLE "SavedSearch" ADD CONSTRAINT "SavedSearch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "NotificationPreference" (
  "userId" UUID NOT NULL,
  "digestEmail" BOOLEAN NOT NULL DEFAULT true,
  "followUpEmail" BOOLEAN NOT NULL DEFAULT true,
  "unsubscribeToken" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId")
);
CREATE UNIQUE INDEX "NotificationPreference_unsubscribeToken_key" ON "NotificationPreference"("unsubscribeToken");
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DigestDelivery" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "jobCount" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "DigestDelivery_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DigestDelivery_sentAt_idx" ON "DigestDelivery"("sentAt");
CREATE INDEX "DigestDelivery_userId_idx" ON "DigestDelivery"("userId");
ALTER TABLE "DigestDelivery" ADD CONSTRAINT "DigestDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
