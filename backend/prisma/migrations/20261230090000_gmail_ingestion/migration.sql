-- CreateEnum
CREATE TYPE "RecruitmentCategory" AS ENUM ('CONFIRMED_ALERTS', 'POSSIBLE', 'REGISTRATION', 'APPLICATION_UPDATES');

-- CreateEnum
CREATE TYPE "EmailMessageStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED', 'IGNORED');

-- CreateEnum
CREATE TYPE "GmailSyncTrigger" AS ENUM ('MANUAL', 'SCHEDULED', 'HISTORICAL');

-- CreateEnum
CREATE TYPE "GmailSyncStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');

-- CreateTable
CREATE TABLE "GmailConnection" (
    "userId" UUID NOT NULL,
    "generation" UUID NOT NULL,
    "emailAddress" VARCHAR(320) NOT NULL,
    "access" TEXT NOT NULL,
    "refresh" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "needsReauth" BOOLEAN NOT NULL DEFAULT false,
    "refreshingUntil" TIMESTAMP(3),
    "historyId" VARCHAR(32),
    "syncedThrough" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailConnection_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "GmailAuthState" (
    "userId" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailAuthState_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "IngestionSettings" (
    "userId" UUID NOT NULL,
    "syncPaused" BOOLEAN NOT NULL DEFAULT false,
    "syncDays" INTEGER[] DEFAULT ARRAY[1, 4]::INTEGER[],
    "syncTime" VARCHAR(5) NOT NULL DEFAULT '08:00',
    "historyDays" INTEGER NOT NULL DEFAULT 90,
    "retentionDays" INTEGER NOT NULL DEFAULT 90,
    "digestEnabled" BOOLEAN NOT NULL DEFAULT true,
    "digestDay" INTEGER NOT NULL DEFAULT 1,
    "digestTime" VARCHAR(5) NOT NULL DEFAULT '08:00',
    "digestRecipient" VARCHAR(320),
    "digestRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IngestionSettings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "RecruitmentSource" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "companyName" VARCHAR(160) NOT NULL,
    "senderEmail" VARCHAR(320) NOT NULL,
    "senderDomain" VARCHAR(255) NOT NULL,
    "category" "RecruitmentCategory" NOT NULL DEFAULT 'POSSIBLE',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "reviewedAt" TIMESTAMP(3),
    "directLinks" BOOLEAN,
    "firstEmailAt" TIMESTAMP(3),
    "lastEmailAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecruitmentSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sourceId" UUID,
    "gmailMessageId" VARCHAR(64) NOT NULL,
    "isJobAlert" BOOLEAN NOT NULL DEFAULT false,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "status" "EmailMessageStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "errorCode" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobEmailReference" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "emailMessageId" UUID,
    "externalJobId" VARCHAR(160),
    "confidence" INTEGER NOT NULL,
    "loginRequired" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobEmailReference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GmailSyncRun" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sourceId" UUID,
    "trigger" "GmailSyncTrigger" NOT NULL,
    "status" "GmailSyncStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "emailsChecked" INTEGER NOT NULL DEFAULT 0,
    "jobsAdded" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "errorCode" VARCHAR(64),

    CONSTRAINT "GmailSyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobAlertDelivery" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobKey" VARCHAR(64) NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobAlertDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecruitmentSource_userId_category_idx" ON "RecruitmentSource"("userId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "RecruitmentSource_userId_senderEmail_key" ON "RecruitmentSource"("userId", "senderEmail");

-- CreateIndex
CREATE INDEX "EmailMessage_userId_status_nextAttemptAt_idx" ON "EmailMessage"("userId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EmailMessage_sourceId_receivedAt_idx" ON "EmailMessage"("sourceId", "receivedAt");

-- CreateIndex
CREATE INDEX "EmailMessage_receivedAt_idx" ON "EmailMessage"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_userId_gmailMessageId_key" ON "EmailMessage"("userId", "gmailMessageId");

-- CreateIndex
CREATE INDEX "JobEmailReference_userId_createdAt_idx" ON "JobEmailReference"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "JobEmailReference_sourceId_idx" ON "JobEmailReference"("sourceId");

-- CreateIndex
CREATE INDEX "JobEmailReference_emailMessageId_idx" ON "JobEmailReference"("emailMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "JobEmailReference_jobId_emailMessageId_key" ON "JobEmailReference"("jobId", "emailMessageId");

-- CreateIndex
CREATE INDEX "GmailSyncRun_userId_startedAt_idx" ON "GmailSyncRun"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "GmailSyncRun_sourceId_idx" ON "GmailSyncRun"("sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "JobAlertDelivery_userId_jobKey_key" ON "JobAlertDelivery"("userId", "jobKey");

-- AddForeignKey
ALTER TABLE "GmailConnection" ADD CONSTRAINT "GmailConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailAuthState" ADD CONSTRAINT "GmailAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IngestionSettings" ADD CONSTRAINT "IngestionSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentSource" ADD CONSTRAINT "RecruitmentSource_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "RecruitmentSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobEmailReference" ADD CONSTRAINT "JobEmailReference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobEmailReference" ADD CONSTRAINT "JobEmailReference_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobEmailReference" ADD CONSTRAINT "JobEmailReference_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "RecruitmentSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobEmailReference" ADD CONSTRAINT "JobEmailReference_emailMessageId_fkey" FOREIGN KEY ("emailMessageId") REFERENCES "EmailMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailSyncRun" ADD CONSTRAINT "GmailSyncRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailSyncRun" ADD CONSTRAINT "GmailSyncRun_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "RecruitmentSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobAlertDelivery" ADD CONSTRAINT "JobAlertDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

