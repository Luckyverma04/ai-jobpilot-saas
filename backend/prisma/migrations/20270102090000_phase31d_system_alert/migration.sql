-- Phase 31D: cooldown and failure streak for administrator alerts. A new table only, so
-- existing queries are unaffected; until it exists, alerting does nothing.
CREATE TABLE "SystemAlert" (
    "key" VARCHAR(64) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SystemAlert_pkey" PRIMARY KEY ("key")
);
