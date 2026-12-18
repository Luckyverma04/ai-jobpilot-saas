-- CreateTable
CREATE TABLE "InterviewProjectGuide" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "interviewProfileId" UUID,
    "projectKey" VARCHAR(80) NOT NULL,
    "projectTitle" VARCHAR(180) NOT NULL,
    "isManual" BOOLEAN NOT NULL DEFAULT false,
    "repositoryUrl" VARCHAR(512),
    "sourceSnapshot" JSONB NOT NULL,
    "deepDivePayload" JSONB NOT NULL,
    "generationMode" "InterviewGenerationMode" NOT NULL DEFAULT 'DETERMINISTIC',
    "inputHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewProjectGuide_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InterviewProjectGuide_userId_updatedAt_idx" ON "InterviewProjectGuide"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "InterviewProjectGuide_interviewProfileId_userId_idx" ON "InterviewProjectGuide"("interviewProfileId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewProjectGuide_id_userId_key" ON "InterviewProjectGuide"("id", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewProjectGuide_userId_projectKey_key" ON "InterviewProjectGuide"("userId", "projectKey");

-- AddForeignKey
ALTER TABLE "InterviewProjectGuide" ADD CONSTRAINT "InterviewProjectGuide_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewProjectGuide" ADD CONSTRAINT "InterviewProjectGuide_interviewProfileId_userId_fkey" FOREIGN KEY ("interviewProfileId", "userId") REFERENCES "InterviewProfile"("id", "userId") ON DELETE SET NULL ON UPDATE NO ACTION;
