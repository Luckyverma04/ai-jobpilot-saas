-- Phase 25: discovery quality. Additive only; existing rows are re-indexed by `npm run jobs:index`
-- (searchVersion IS NULL marks rows indexed before this release).
CREATE TYPE "JobReportReason" AS ENUM ('SCAM', 'EXPIRED', 'DUPLICATE', 'WRONG_DETAILS');
CREATE TYPE "JobReportStatus" AS ENUM ('OPEN', 'CONFIRMED', 'DISMISSED');

ALTER TABLE "Job" ADD COLUMN "dedupeKey" TEXT,
ADD COLUMN "duplicateOfId" UUID,
ADD COLUMN "riskLevel" TEXT,
ADD COLUMN "riskReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "riskEscalated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "salaryPeriod" TEXT,
ADD COLUMN "salaryMinInrYearly" INTEGER,
ADD COLUMN "salaryMaxInrYearly" INTEGER,
ADD COLUMN "lastSeenAt" TIMESTAMP(3),
ADD COLUMN "searchVersion" INTEGER;

CREATE TABLE "DiscoveryProfile" (
    "userId" UUID NOT NULL,
    "likedTags" JSONB NOT NULL DEFAULT '{}',
    "dislikedTags" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscoveryProfile_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "CompanyWatch" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "companyKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "lastNotifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyWatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "JobReport" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "reason" "JobReportReason" NOT NULL,
    "note" TEXT,
    "status" "JobReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobReport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CompanyWatch_companyKey_idx" ON "CompanyWatch"("companyKey");
CREATE UNIQUE INDEX "CompanyWatch_userId_companyKey_key" ON "CompanyWatch"("userId", "companyKey");
CREATE INDEX "JobReport_status_createdAt_idx" ON "JobReport"("status", "createdAt");
CREATE INDEX "JobReport_jobId_reason_idx" ON "JobReport"("jobId", "reason");
CREATE UNIQUE INDEX "JobReport_userId_jobId_key" ON "JobReport"("userId", "jobId");
CREATE INDEX "Job_dedupeKey_idx" ON "Job"("dedupeKey");
CREATE INDEX "Job_duplicateOfId_idx" ON "Job"("duplicateOfId");
CREATE INDEX "Job_isExpired_duplicateOfId_riskLevel_idx" ON "Job"("isExpired", "duplicateOfId", "riskLevel");
CREATE INDEX "Job_searchVersion_idx" ON "Job"("searchVersion");

ALTER TABLE "Job" ADD CONSTRAINT "Job_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DiscoveryProfile" ADD CONSTRAINT "DiscoveryProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyWatch" ADD CONSTRAINT "CompanyWatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobReport" ADD CONSTRAINT "JobReport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JobReport" ADD CONSTRAINT "JobReport_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;
