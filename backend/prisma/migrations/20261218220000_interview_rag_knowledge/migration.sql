-- CreateEnum
CREATE TYPE "KnowledgeVisibility" AS ENUM ('PRIVATE', 'ADMIN_APPROVED_SHARED');

-- CreateEnum
CREATE TYPE "KnowledgeSourceType" AS ENUM ('NOTES', 'PDF', 'MARKDOWN', 'TEXT', 'TRANSCRIPT', 'PROJECT_DOC');

-- CreateTable
CREATE TABLE "KnowledgeDocument" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "visibility" "KnowledgeVisibility" NOT NULL DEFAULT 'PRIVATE',
    "sourceType" "KnowledgeSourceType" NOT NULL DEFAULT 'NOTES',
    "title" VARCHAR(200) NOT NULL,
    "topic" VARCHAR(120) NOT NULL,
    "originalFileName" VARCHAR(240),
    "sha256" VARCHAR(64) NOT NULL,
    "videoId" VARCHAR(120),
    "contentVersion" INTEGER NOT NULL DEFAULT 1,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "embeddingModel" VARCHAR(120),
    "embeddingDim" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeChunk" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "visibility" "KnowledgeVisibility" NOT NULL DEFAULT 'PRIVATE',
    "chunkIndex" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "pageNumber" INTEGER,
    "startSeconds" DOUBLE PRECISION,
    "endSeconds" DOUBLE PRECISION,
    "sectionTitle" VARCHAR(200),
    "embeddingModel" VARCHAR(120),
    "embeddingDim" INTEGER,
    "embeddingJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewResourceSave" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewResourceSave_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "KnowledgeDocument_userId_visibility_createdAt_idx" ON "KnowledgeDocument"("userId", "visibility", "createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeDocument_visibility_topic_idx" ON "KnowledgeDocument"("visibility", "topic");

-- CreateIndex
CREATE INDEX "KnowledgeDocument_userId_sha256_idx" ON "KnowledgeDocument"("userId", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeDocument_id_userId_key" ON "KnowledgeDocument"("id", "userId");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_ownerId_visibility_idx" ON "KnowledgeChunk"("ownerId", "visibility");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_documentId_ownerId_idx" ON "KnowledgeChunk"("documentId", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeChunk_documentId_chunkIndex_key" ON "KnowledgeChunk"("documentId", "chunkIndex");

-- CreateIndex
CREATE INDEX "InterviewResourceSave_userId_createdAt_idx" ON "InterviewResourceSave"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewResourceSave_userId_documentId_key" ON "InterviewResourceSave"("userId", "documentId");

-- AddForeignKey
ALTER TABLE "KnowledgeDocument" ADD CONSTRAINT "KnowledgeDocument_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_documentId_ownerId_fkey" FOREIGN KEY ("documentId", "ownerId") REFERENCES "KnowledgeDocument"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewResourceSave" ADD CONSTRAINT "InterviewResourceSave_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewResourceSave" ADD CONSTRAINT "InterviewResourceSave_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "KnowledgeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
