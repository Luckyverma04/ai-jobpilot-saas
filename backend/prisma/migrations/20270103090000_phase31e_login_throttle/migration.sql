-- Phase 31E: per-account login backoff. A new table only, so existing queries are unaffected and
-- the absence of a row means "no failed attempts".
CREATE TABLE "LoginThrottle" (
    "userId" UUID NOT NULL,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),

    CONSTRAINT "LoginThrottle_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "LoginThrottle" ADD CONSTRAINT "LoginThrottle_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
