-- Phase 35C: admin two-factor login with authenticator codes and recovery codes (additive only)

ALTER TABLE "User"
    ADD COLUMN "totpSecretEnc" TEXT,
    ADD COLUMN "totpEnabledAt" TIMESTAMP(3),
    ADD COLUMN "totpLastStep" INTEGER;

ALTER TABLE "RefreshToken" ADD COLUMN "mfaVerifiedAt" TIMESTAMP(3);

CREATE TABLE "AdminRecoveryCode" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminRecoveryCode_codeHash_key" ON "AdminRecoveryCode"("codeHash");
CREATE INDEX "AdminRecoveryCode_userId_idx" ON "AdminRecoveryCode"("userId");

ALTER TABLE "AdminRecoveryCode"
    ADD CONSTRAINT "AdminRecoveryCode_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
