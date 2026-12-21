-- Phase 26: Personal AI Career Agent (additive only)

CREATE TYPE "AgentMessageRole" AS ENUM ('USER', 'ASSISTANT', 'TOOL');
CREATE TYPE "AgentEngine" AS ENUM ('DETERMINISTIC', 'AI');
CREATE TYPE "AgentActionType" AS ENUM (
  'SAVE_JOB',
  'HIDE_JOB',
  'CREATE_APPLICATION',
  'ADD_NOTE',
  'CREATE_SAVED_SEARCH',
  'FOLLOW_COMPANY',
  'CREATE_REMINDER'
);
CREATE TYPE "AgentActionStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "AgentMemoryKind" AS ENUM ('PREFERENCE', 'GOAL', 'FACT', 'CONSTRAINT');
CREATE TYPE "AgentMemorySource" AS ENUM ('USER', 'AGENT_SUGGESTED');

CREATE TABLE "AgentConversation" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "summary" TEXT,
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AgentConversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentMessage" (
  "id" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "role" "AgentMessageRole" NOT NULL,
  "content" TEXT NOT NULL,
  "dataSummary" TEXT,
  "suggestion" TEXT,
  "citations" JSONB NOT NULL DEFAULT '[]',
  "actions" JSONB NOT NULL DEFAULT '[]',
  "suggestedMemories" JSONB NOT NULL DEFAULT '[]',
  "intent" VARCHAR(48),
  "engine" "AgentEngine" NOT NULL DEFAULT 'DETERMINISTIC',
  "tokens" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "AgentMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentPendingAction" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "type" "AgentActionType" NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "description" VARCHAR(400) NOT NULL,
  "payload" JSONB NOT NULL,
  "payloadHash" VARCHAR(64) NOT NULL,
  "status" "AgentActionStatus" NOT NULL DEFAULT 'PENDING',
  "result" JSONB,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "confirmedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AgentPendingAction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentMemory" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "kind" "AgentMemoryKind" NOT NULL,
  "text" VARCHAR(300) NOT NULL,
  "source" "AgentMemorySource" NOT NULL DEFAULT 'USER',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AgentMemory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentSettings" (
  "userId" UUID NOT NULL,
  "memoryEnabled" BOOLEAN NOT NULL DEFAULT true,
  "cachedPlanDate" VARCHAR(16),
  "cachedDayPlan" JSONB,
  "cachedWeekPlan" JSONB,
  "dailyAiDate" VARCHAR(16),
  "dailyAiCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AgentSettings_pkey" PRIMARY KEY ("userId")
);

CREATE UNIQUE INDEX "AgentConversation_id_userId_key" ON "AgentConversation"("id", "userId");
CREATE INDEX "AgentConversation_userId_updatedAt_idx" ON "AgentConversation"("userId", "updatedAt");
CREATE INDEX "AgentConversation_userId_archivedAt_updatedAt_idx" ON "AgentConversation"("userId", "archivedAt", "updatedAt");

CREATE INDEX "AgentMessage_conversationId_createdAt_idx" ON "AgentMessage"("conversationId", "createdAt");
CREATE INDEX "AgentMessage_userId_createdAt_idx" ON "AgentMessage"("userId", "createdAt");

CREATE UNIQUE INDEX "AgentPendingAction_id_userId_key" ON "AgentPendingAction"("id", "userId");
CREATE INDEX "AgentPendingAction_userId_conversationId_createdAt_idx" ON "AgentPendingAction"("userId", "conversationId", "createdAt");
CREATE INDEX "AgentPendingAction_userId_status_expiresAt_idx" ON "AgentPendingAction"("userId", "status", "expiresAt");

CREATE UNIQUE INDEX "AgentMemory_id_userId_key" ON "AgentMemory"("id", "userId");
CREATE INDEX "AgentMemory_userId_updatedAt_idx" ON "AgentMemory"("userId", "updatedAt");

ALTER TABLE "AgentConversation"
  ADD CONSTRAINT "AgentConversation_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentMessage"
  ADD CONSTRAINT "AgentMessage_conversationId_userId_fkey"
  FOREIGN KEY ("conversationId", "userId") REFERENCES "AgentConversation"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentMessage"
  ADD CONSTRAINT "AgentMessage_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentPendingAction"
  ADD CONSTRAINT "AgentPendingAction_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentPendingAction"
  ADD CONSTRAINT "AgentPendingAction_conversationId_userId_fkey"
  FOREIGN KEY ("conversationId", "userId") REFERENCES "AgentConversation"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentMemory"
  ADD CONSTRAINT "AgentMemory_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentSettings"
  ADD CONSTRAINT "AgentSettings_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
