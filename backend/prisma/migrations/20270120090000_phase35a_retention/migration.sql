-- Phase 35A: Retention emails, weekly digest, signed outcome taps & aggregate retention tracking

ALTER TABLE "User" ADD COLUMN "lastSeenAt" TIMESTAMP(3);
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");
CREATE INDEX "User_lastSeenAt_idx" ON "User"("lastSeenAt");

ALTER TABLE "NotificationPreference"
  ADD COLUMN "weeklyEmail" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "unsubscribedAt" TIMESTAMP(3);

ALTER TABLE "DigestDelivery"
  ADD COLUMN "kind" VARCHAR(16) NOT NULL DEFAULT 'DAILY',
  ADD COLUMN "weekKey" VARCHAR(16);

CREATE UNIQUE INDEX "DigestDelivery_userId_kind_weekKey_key" ON "DigestDelivery"("userId", "kind", "weekKey");
CREATE INDEX "DigestDelivery_kind_sentAt_idx" ON "DigestDelivery"("kind", "sentAt");

ALTER TABLE "Application"
  ADD COLUMN "outcomeAskedAt" TIMESTAMP(3),
  ADD COLUMN "outcomeSource" VARCHAR(16),
  ADD COLUMN "outcomeUpdatedAt" TIMESTAMP(3);

CREATE INDEX "Application_userId_status_appliedAt_idx" ON "Application"("userId", "status", "appliedAt");

CREATE TABLE "OutcomeTapToken" (
    "id" UUID NOT NULL,
    "promptGroupId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "targetStatus" VARCHAR(24) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutcomeTapToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OutcomeTapToken_tokenHash_key" ON "OutcomeTapToken"("tokenHash");
CREATE INDEX "OutcomeTapToken_userId_applicationId_idx" ON "OutcomeTapToken"("userId", "applicationId");
CREATE INDEX "OutcomeTapToken_promptGroupId_idx" ON "OutcomeTapToken"("promptGroupId");
CREATE INDEX "OutcomeTapToken_expiresAt_idx" ON "OutcomeTapToken"("expiresAt");

ALTER TABLE "OutcomeTapToken"
  ADD CONSTRAINT "OutcomeTapToken_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OutcomeTapToken"
  ADD CONSTRAINT "OutcomeTapToken_applicationId_fkey"
  FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;
