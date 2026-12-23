-- CreateTable
CREATE TABLE "UserOnboarding" (
    "userId" UUID NOT NULL,
    "step" INTEGER NOT NULL DEFAULT 1,
    "completedAt" TIMESTAMP(3),
    "skippedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserOnboarding_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "TrialCreditGrant" (
    "userId" UUID NOT NULL,
    "granted" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "expiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrialCreditGrant_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "TrialCreditGrant_expiredAt_expiresAt_idx" ON "TrialCreditGrant"("expiredAt", "expiresAt");

-- AddForeignKey
ALTER TABLE "UserOnboarding" ADD CONSTRAINT "UserOnboarding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrialCreditGrant" ADD CONSTRAINT "TrialCreditGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing accounts created before this migration are ineligible for new-user trial credits.
INSERT INTO "TrialCreditGrant" ("userId", "granted", "remaining", "expiresAt", "expiredAt", "createdAt", "updatedAt")
SELECT "id", 0, 0, NOW(), NOW(), NOW(), NOW()
FROM "User"
WHERE "deletedAt" IS NULL
ON CONFLICT ("userId") DO NOTHING;
