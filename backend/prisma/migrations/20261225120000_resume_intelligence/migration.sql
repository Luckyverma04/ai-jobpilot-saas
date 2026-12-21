-- AlterTable
ALTER TABLE "ResumeVersion" ADD COLUMN     "layoutFlags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "derivedOwnerId" UUID,
ADD COLUMN     "derivedResumeVersionId" UUID;

-- CreateTable
CREATE TABLE "ResumeAnalysis" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "resumeVersionId" UUID NOT NULL,
    "jobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "inputHash" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "report" JSONB NOT NULL,
    "engine" TEXT NOT NULL DEFAULT 'DETERMINISTIC',

    CONSTRAINT "ResumeAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResumeDerivedVersion" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "resumeVersionId" UUID NOT NULL,
    "jobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "label" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "atsScore" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResumeDerivedVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ResumeAnalysis_userId_resumeVersionId_inputHash_key" ON "ResumeAnalysis"("userId", "resumeVersionId", "inputHash");

-- CreateIndex
CREATE INDEX "ResumeDerivedVersion_userId_resumeVersionId_idx" ON "ResumeDerivedVersion"("userId", "resumeVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "ResumeDerivedVersion_id_userId_key" ON "ResumeDerivedVersion"("id", "userId");

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_derivedResumeVersionId_derivedOwnerId_fkey" FOREIGN KEY ("derivedResumeVersionId", "derivedOwnerId") REFERENCES "ResumeDerivedVersion"("id", "userId") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ResumeAnalysis" ADD CONSTRAINT "ResumeAnalysis_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeAnalysis" ADD CONSTRAINT "ResumeAnalysis_resumeVersionId_userId_fkey" FOREIGN KEY ("resumeVersionId", "userId") REFERENCES "ResumeVersion"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeAnalysis" ADD CONSTRAINT "ResumeAnalysis_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeDerivedVersion" ADD CONSTRAINT "ResumeDerivedVersion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeDerivedVersion" ADD CONSTRAINT "ResumeDerivedVersion_resumeVersionId_userId_fkey" FOREIGN KEY ("resumeVersionId", "userId") REFERENCES "ResumeVersion"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeDerivedVersion" ADD CONSTRAINT "ResumeDerivedVersion_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Keep both nullable FK columns in sync when the referenced draft is removed.
ALTER TABLE "Application" ADD CONSTRAINT "derived_owner_check" CHECK (
 ("derivedResumeVersionId" IS NULL AND "derivedOwnerId" IS NULL) OR
 ("derivedResumeVersionId" IS NOT NULL AND "derivedOwnerId" IS NOT NULL AND "derivedOwnerId" = "userId")
);
