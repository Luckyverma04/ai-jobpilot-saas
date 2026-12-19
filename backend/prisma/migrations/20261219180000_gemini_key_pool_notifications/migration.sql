-- Additive migration for Admin-only Gemini API Key Pool and quota notification guards

ALTER TABLE "AiGlobalSettings"
  ADD COLUMN "geminiDailyReminderEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "geminiDailyReminderHourUtc" INTEGER NOT NULL DEFAULT 9,
  ADD COLUMN "geminiAdminAlertEmail" VARCHAR(254),
  ADD COLUMN "lastGeminiReminderDateKey" VARCHAR(16);

CREATE TABLE "GeminiApiKey" (
  "id" UUID NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "encryptedApiKey" TEXT NOT NULL,
  "keyMask" VARCHAR(32) NOT NULL,
  "keyFingerprint" VARCHAR(64) NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "priority" INTEGER NOT NULL DEFAULT 1,
  "dailyLimit" INTEGER NOT NULL DEFAULT 20,
  "requestsToday" INTEGER NOT NULL DEFAULT 0,
  "dateKey" VARCHAR(16) NOT NULL DEFAULT '',
  "healthStatus" VARCHAR(32) NOT NULL DEFAULT 'HEALTHY',
  "cooldownUntil" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3),
  "lastErrorKind" VARCHAR(32),
  "lastAdminAlertAt" TIMESTAMP(3),
  "lastAdminAlertDateKey" VARCHAR(16),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "GeminiApiKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GeminiApiKey_keyFingerprint_key" ON "GeminiApiKey"("keyFingerprint");
CREATE INDEX "GeminiApiKey_enabled_priority_idx" ON "GeminiApiKey"("enabled", "priority");
CREATE INDEX "GeminiApiKey_dateKey_idx" ON "GeminiApiKey"("dateKey");

CREATE TABLE "GeminiQuotaNoticeLog" (
  "userId" UUID NOT NULL,
  "lastNotifiedAt" TIMESTAMP(3) NOT NULL,
  "dateKey" VARCHAR(16) NOT NULL,

  CONSTRAINT "GeminiQuotaNoticeLog_pkey" PRIMARY KEY ("userId")
);

CREATE INDEX "GeminiQuotaNoticeLog_dateKey_idx" ON "GeminiQuotaNoticeLog"("dateKey");

ALTER TABLE "GeminiQuotaNoticeLog"
  ADD CONSTRAINT "GeminiQuotaNoticeLog_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
