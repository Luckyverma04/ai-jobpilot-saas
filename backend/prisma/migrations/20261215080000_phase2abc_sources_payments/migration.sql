ALTER TYPE "JobSourceType" ADD VALUE 'HIMALAYAS';
ALTER TYPE "JobSourceType" ADD VALUE 'JOBICY';
ALTER TYPE "JobSourceType" ADD VALUE 'REMOTEOK';
ALTER TYPE "JobSourceType" ADD VALUE 'WEWORKREMOTELY';
ALTER TYPE "JobSourceType" ADD VALUE 'HN_HIRING';

ALTER TABLE "Subscription"
  ADD COLUMN "provider" TEXT,
  ADD COLUMN "providerCustomerId" TEXT,
  ADD COLUMN "providerSubscriptionId" TEXT,
  ADD COLUMN "providerOrderId" TEXT,
  ADD COLUMN "providerPaymentId" TEXT;

CREATE UNIQUE INDEX "Subscription_providerSubscriptionId_key" ON "Subscription"("providerSubscriptionId");

ALTER TABLE "BillingEvent" ADD COLUMN "externalEventId" TEXT;

CREATE UNIQUE INDEX "BillingEvent_externalEventId_key" ON "BillingEvent"("externalEventId");
