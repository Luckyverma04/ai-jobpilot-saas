-- CreateTable
CREATE TABLE "MatchRunLease" (
    "userId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "instanceId" VARCHAR(120) NOT NULL,

    CONSTRAINT "MatchRunLease_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "MatchRunLease_expiresAt_idx" ON "MatchRunLease"("expiresAt");

-- AddForeignKey
ALTER TABLE "MatchRunLease" ADD CONSTRAINT "MatchRunLease_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
