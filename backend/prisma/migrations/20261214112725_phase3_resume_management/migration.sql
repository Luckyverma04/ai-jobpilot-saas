-- CreateEnum
CREATE TYPE "ResumeParseStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "ResumeFileType" AS ENUM ('PDF', 'DOCX');

-- CreateTable
CREATE TABLE "Resume" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "targetRole" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "activeVersionId" UUID,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Resume_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResumeVersion" (
    "id" UUID NOT NULL,
    "resumeId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "fileType" "ResumeFileType" NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "extractedText" TEXT NOT NULL,
    "parseStatus" "ResumeParseStatus" NOT NULL DEFAULT 'PENDING',
    "parseError" TEXT,
    "aiModel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResumeVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResumeParsedData" (
    "id" UUID NOT NULL,
    "resumeVersionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "structuredData" JSONB NOT NULL,
    "userEdited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResumeParsedData_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Resume_userId_deletedAt_updatedAt_idx" ON "Resume"("userId", "deletedAt", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Resume_id_userId_key" ON "Resume"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Resume_activeVersionId_id_userId_key" ON "Resume"("activeVersionId", "id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeVersion_storageKey_key" ON "ResumeVersion"("storageKey");

-- CreateIndex
CREATE INDEX "ResumeVersion_userId_resumeId_idx" ON "ResumeVersion"("userId", "resumeId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeVersion_resumeId_versionNumber_key" ON "ResumeVersion"("resumeId", "versionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeVersion_id_userId_key" ON "ResumeVersion"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeVersion_id_resumeId_userId_key" ON "ResumeVersion"("id", "resumeId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeParsedData_resumeVersionId_key" ON "ResumeParsedData"("resumeVersionId");

-- CreateIndex
CREATE INDEX "ResumeParsedData_userId_idx" ON "ResumeParsedData"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeParsedData_resumeVersionId_userId_key" ON "ResumeParsedData"("resumeVersionId", "userId");

-- AddForeignKey
ALTER TABLE "Resume" ADD CONSTRAINT "Resume_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Resume" ADD CONSTRAINT "Resume_activeVersionId_id_userId_fkey" FOREIGN KEY ("activeVersionId", "id", "userId") REFERENCES "ResumeVersion"("id", "resumeId", "userId") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ResumeVersion" ADD CONSTRAINT "ResumeVersion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeVersion" ADD CONSTRAINT "ResumeVersion_resumeId_userId_fkey" FOREIGN KEY ("resumeId", "userId") REFERENCES "Resume"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeParsedData" ADD CONSTRAINT "ResumeParsedData_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeParsedData" ADD CONSTRAINT "ResumeParsedData_resumeVersionId_userId_fkey" FOREIGN KEY ("resumeVersionId", "userId") REFERENCES "ResumeVersion"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Resume_one_default" ON "Resume" ("userId") WHERE "isDefault" AND "deletedAt" IS NULL;
