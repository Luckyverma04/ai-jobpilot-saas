-- Additive: reserve AI credits before provider calls, then settle or release.
ALTER TABLE "AiOperationLedger" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'CHARGED';
ALTER TABLE "AiOperationLedger" ADD COLUMN "reservedAt" TIMESTAMP(3);
ALTER TABLE "AiOperationLedger" ADD COLUMN "settledAt" TIMESTAMP(3);
ALTER TABLE "AiOperationLedger" ADD COLUMN "bonusPortion" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "AiOperationLedger_status_reservedAt_idx" ON "AiOperationLedger"("status", "reservedAt");
