-- Phase 31A: privacy-aware AI routing. New tables only, so existing queries are unaffected
-- and the absence of a row means "no consent" / "not approved".
CREATE TABLE "UserAiConsent" (
    "userId" UUID NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "version" VARCHAR(32) NOT NULL,

    CONSTRAINT "UserAiConsent_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "AiPersonalDataApproval" (
    "targetType" VARCHAR(16) NOT NULL,
    "targetId" VARCHAR(64) NOT NULL,
    "termsRef" VARCHAR(300) NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "approvedById" UUID,

    CONSTRAINT "AiPersonalDataApproval_pkey" PRIMARY KEY ("targetType","targetId")
);

ALTER TABLE "UserAiConsent" ADD CONSTRAINT "UserAiConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
