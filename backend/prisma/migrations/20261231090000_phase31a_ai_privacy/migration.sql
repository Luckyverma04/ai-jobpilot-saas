-- Phase 31A: privacy-aware AI routing. Additive only; every default means
-- "not approved" / "no consent", so existing rows fail closed.
ALTER TABLE "User" ADD COLUMN "aiProcessingConsentAt" TIMESTAMP(3),
ADD COLUMN "aiProcessingConsentVersion" VARCHAR(32);

ALTER TABLE "GeminiApiKey" ADD COLUMN "personalDataApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "personalDataTermsRef" VARCHAR(300),
ADD COLUMN "personalDataApprovedAt" TIMESTAMP(3),
ADD COLUMN "personalDataApprovedById" UUID;

ALTER TABLE "AiProviderConfig" ADD COLUMN "personalDataApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "personalDataTermsRef" VARCHAR(300),
ADD COLUMN "personalDataApprovedAt" TIMESTAMP(3),
ADD COLUMN "personalDataApprovedById" UUID;
