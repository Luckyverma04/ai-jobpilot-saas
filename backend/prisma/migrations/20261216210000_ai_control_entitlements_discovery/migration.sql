ALTER TYPE "JobSourceType" ADD VALUE 'RECRUITEE';
ALTER TYPE "JobSourceType" ADD VALUE 'JOOBLE';
ALTER TYPE "JobSourceType" ADD VALUE 'JSEARCH';
ALTER TYPE "JobSourceType" ADD VALUE 'CAREERJET_IN';
ALTER TYPE "JobSourceType" ADD VALUE 'THE_MUSE';

ALTER TABLE "JobSource"
  ADD COLUMN "successfulSyncCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failedSyncCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastSuccessAt" TIMESTAMP(3),
  ADD COLUMN "lastInvalidCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastDuplicateCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastFetchedCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quotaUsedToday" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "quotaResetAt" TIMESTAMP(3),
  ADD COLUMN "missingCredentialState" TEXT;

ALTER TABLE "Subscription"
  ADD COLUMN "entitlementOverrides" JSONB,
  ADD COLUMN "grantedByAdminId" UUID,
  ADD COLUMN "adminNote" TEXT;

ALTER TABLE "UsageCredit"
  ALTER COLUMN "aiCreditsRemaining" SET DEFAULT 3,
  ADD COLUMN "dailySearchesUsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "dailyMatchRunsUsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "monthlyResetAt" TIMESTAMP(3);

CREATE TABLE "AiProviderConfig" (
  "id" UUID NOT NULL,
  "vendor" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "selectedModel" TEXT NOT NULL,
  "encryptedApiKey" TEXT,
  "keyMask" TEXT,
  "keyFingerprint" TEXT,
  "baseUrl" TEXT,
  "dailyRequestBudget" INTEGER NOT NULL DEFAULT 20,
  "freePoolDailyBudget" INTEGER,
  "premiumPoolDailyBudget" INTEGER,
  "monthlySpendLimitUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "isPaid" BOOLEAN NOT NULL DEFAULT false,
  "healthStatus" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
  "cooldownUntil" TIMESTAMP(3),
  "lastSuccessAt" TIMESTAMP(3),
  "lastFailureAt" TIMESTAMP(3),
  "lastError" TEXT,
  "lastErrorKind" TEXT,
  "configVersion" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiProviderConfig_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiProviderConfig_vendor_key" ON "AiProviderConfig"("vendor");

CREATE TABLE "AiGlobalSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "failoverEnabled" BOOLEAN NOT NULL DEFAULT true,
  "paidProvidersEnabled" BOOLEAN NOT NULL DEFAULT false,
  "emergencyDisableExternalAi" BOOLEAN NOT NULL DEFAULT false,
  "allowlistFreeModels" JSONB,
  "planAllowances" JSONB,
  "configVersion" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiGlobalSettings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AiProviderUsage" (
  "id" UUID NOT NULL,
  "vendor" TEXT NOT NULL,
  "dateKey" TEXT NOT NULL,
  "monthKey" TEXT NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'ALL',
  "reservedCount" INTEGER NOT NULL DEFAULT 0,
  "requestCount" INTEGER NOT NULL DEFAULT 0,
  "successCount" INTEGER NOT NULL DEFAULT 0,
  "failureCount" INTEGER NOT NULL DEFAULT 0,
  "inputTokens" INTEGER NOT NULL DEFAULT 0,
  "outputTokens" INTEGER NOT NULL DEFAULT 0,
  "totalLatencyMs" INTEGER NOT NULL DEFAULT 0,
  "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "alert50Sent" BOOLEAN NOT NULL DEFAULT false,
  "alert80Sent" BOOLEAN NOT NULL DEFAULT false,
  "alert90Sent" BOOLEAN NOT NULL DEFAULT false,
  "alert100Sent" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AiProviderUsage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiProviderUsage_vendor_dateKey_pool_key" ON "AiProviderUsage"("vendor", "dateKey", "pool");
CREATE INDEX "AiProviderUsage_monthKey_vendor_idx" ON "AiProviderUsage"("monthKey", "vendor");

CREATE TABLE "AiRequestLog" (
  "id" UUID NOT NULL,
  "userId" UUID,
  "operation" TEXT NOT NULL,
  "vendor" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "pool" TEXT NOT NULL DEFAULT 'FREE',
  "success" BOOLEAN NOT NULL,
  "errorKind" TEXT,
  "httpStatus" INTEGER,
  "latencyMs" INTEGER NOT NULL,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "fallbackUsed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiRequestLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiRequestLog_createdAt_idx" ON "AiRequestLog"("createdAt");
CREATE INDEX "AiRequestLog_vendor_createdAt_idx" ON "AiRequestLog"("vendor", "createdAt");
CREATE INDEX "AiRequestLog_success_createdAt_idx" ON "AiRequestLog"("success", "createdAt");

CREATE TABLE "AdminAuditEvent" (
  "id" UUID NOT NULL,
  "adminUserId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AdminAuditEvent_createdAt_idx" ON "AdminAuditEvent"("createdAt");
CREATE INDEX "AdminAuditEvent_adminUserId_createdAt_idx" ON "AdminAuditEvent"("adminUserId", "createdAt");

CREATE TABLE "AiOperationLedger" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "creditsCharged" INTEGER NOT NULL,
  "vendor" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiOperationLedger_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiOperationLedger_userId_idempotencyKey_key" ON "AiOperationLedger"("userId", "idempotencyKey");
CREATE INDEX "AiOperationLedger_createdAt_idx" ON "AiOperationLedger"("createdAt");
