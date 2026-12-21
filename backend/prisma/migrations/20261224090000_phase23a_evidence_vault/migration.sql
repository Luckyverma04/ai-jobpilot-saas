-- Phase 23A: Evidence Vault (public GitHub repository analysis). Additive only.
ALTER TYPE "KnowledgeSourceType" ADD VALUE 'CODE';

CREATE TABLE "ProjectRepository" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "owner" VARCHAR(39) NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "displayName" VARCHAR(160) NOT NULL,
  "url" VARCHAR(200) NOT NULL,
  "defaultBranch" VARCHAR(255) NOT NULL,
  "commitSha" VARCHAR(40) NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'READY',
  "errorCode" VARCHAR(60),
  "fileCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "bytesStored" INTEGER NOT NULL DEFAULT 0,
  "analysis" JSONB NOT NULL,
  "analysisVersion" VARCHAR(16) NOT NULL,
  "aiSummary" JSONB,
  "aiSummaryCommit" VARCHAR(40),
  "knowledgeDocumentId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectRepository_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectRepository_userId_owner_name_key" ON "ProjectRepository"("userId", "owner", "name");
CREATE INDEX "ProjectRepository_userId_updatedAt_idx" ON "ProjectRepository"("userId", "updatedAt");
ALTER TABLE "ProjectRepository" ADD CONSTRAINT "ProjectRepository_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProjectAnalysisRun" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectAnalysisRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProjectAnalysisRun_userId_createdAt_idx" ON "ProjectAnalysisRun"("userId", "createdAt");
ALTER TABLE "ProjectAnalysisRun" ADD CONSTRAINT "ProjectAnalysisRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InterviewProjectGuide" ADD COLUMN "projectRepositoryId" UUID;
ALTER TABLE "InterviewProjectGuide" ADD CONSTRAINT "InterviewProjectGuide_projectRepositoryId_fkey" FOREIGN KEY ("projectRepositoryId") REFERENCES "ProjectRepository"("id") ON DELETE SET NULL ON UPDATE CASCADE;
