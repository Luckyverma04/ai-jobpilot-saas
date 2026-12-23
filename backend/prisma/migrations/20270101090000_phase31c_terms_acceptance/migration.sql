-- Phase 31C: record of accepted Terms and Privacy Policy. A new table only, so existing queries
-- are unaffected and the absence of a row means "not accepted yet".
CREATE TABLE "UserTermsAcceptance" (
    "userId" UUID NOT NULL,
    "version" VARCHAR(32) NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserTermsAcceptance_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "UserTermsAcceptance" ADD CONSTRAINT "UserTermsAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
