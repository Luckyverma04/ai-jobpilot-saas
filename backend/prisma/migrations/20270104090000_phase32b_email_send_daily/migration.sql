-- Phase 32B: aggregate daily sent email count per delivery provider.
-- Additive table only; contains no recipient addresses, user IDs, or email bodies.
CREATE TABLE "EmailSendDaily" (
    "id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailSendDaily_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmailSendDaily_day_idx" ON "EmailSendDaily"("day");

CREATE UNIQUE INDEX "EmailSendDaily_day_provider_key" ON "EmailSendDaily"("day", "provider");
