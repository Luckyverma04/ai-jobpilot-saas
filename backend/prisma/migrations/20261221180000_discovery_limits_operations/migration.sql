ALTER TABLE "Job" ADD COLUMN "searchRank" INTEGER, ADD COLUMN "searchIndia" BOOLEAN,
 ADD COLUMN "searchBand" TEXT, ADD COLUMN "searchTags" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "Job_isExpired_searchIndia_searchBand_postedAt_id_idx" ON "Job" ("isExpired","searchIndia","searchBand","postedAt","id");
CREATE INDEX "Job_searchRank_id_idx" ON "Job" ("searchRank","id");
CREATE INDEX "Job_searchTags_idx" ON "Job" USING GIN ("searchTags");
ALTER TABLE "VerificationToken" ADD COLUMN "delivery" TEXT;
ALTER TABLE "Subscription" ADD COLUMN "providerEventAt" TIMESTAMP(3);
CREATE TABLE "AiCostHold" (
 "id" UUID PRIMARY KEY, "vendor" TEXT NOT NULL, "monthKey" TEXT NOT NULL,
 "amountUsd" DOUBLE PRECISION NOT NULL, "state" TEXT NOT NULL DEFAULT 'RESERVED',
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AiCostHold_vendor_monthKey_idx" ON "AiCostHold"("vendor","monthKey");
CREATE TABLE "MaintenanceRun" (
 "id" UUID PRIMARY KEY, "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "finishedAt" TIMESTAMP(3), "status" TEXT NOT NULL, "summary" JSONB
);
CREATE INDEX "MaintenanceRun_startedAt_idx" ON "MaintenanceRun"("startedAt");
CREATE TABLE "MatchSchedule" (
 "userId" UUID PRIMARY KEY, "lastAttemptAt" TIMESTAMP(3) NOT NULL,
 "lastSuccessAt" TIMESTAMP(3), "nextRunAt" TIMESTAMP(3) NOT NULL, "failures" INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX "MatchSchedule_nextRunAt_idx" ON "MatchSchedule"("nextRunAt");
