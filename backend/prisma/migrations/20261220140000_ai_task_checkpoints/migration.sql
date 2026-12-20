-- Additive migration for resumable AI task checkpoints (key rotation recovery without duplicate execution)

CREATE TABLE "AiTaskCheckpoint" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "operation" VARCHAR(48) NOT NULL,
  "targetId" VARCHAR(128) NOT NULL,
  "status" VARCHAR(32) NOT NULL,
  "completedSteps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "failedStep" VARCHAR(64) NOT NULL,
  "errorKind" VARCHAR(32) NOT NULL,
  "httpStatus" INTEGER,
  "vendor" VARCHAR(32),
  "errorMessage" VARCHAR(300),
  "context" JSONB,
  "configVersion" INTEGER,
  "retriedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AiTaskCheckpoint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AiTaskCheckpoint_userId_operation_targetId_key" ON "AiTaskCheckpoint"("userId", "operation", "targetId");
CREATE INDEX "AiTaskCheckpoint_userId_status_updatedAt_idx" ON "AiTaskCheckpoint"("userId", "status", "updatedAt");
CREATE INDEX "AiTaskCheckpoint_status_createdAt_idx" ON "AiTaskCheckpoint"("status", "createdAt");

ALTER TABLE "AiTaskCheckpoint"
  ADD CONSTRAINT "AiTaskCheckpoint_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
