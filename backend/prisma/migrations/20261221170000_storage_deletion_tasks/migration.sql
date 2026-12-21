CREATE TABLE "StorageDeletionTask" (
  "id" UUID PRIMARY KEY,
  "userId" UUID NOT NULL,
  "resumeId" UUID,
  "versionId" UUID,
  "fileType" "ResumeFileType",
  "storageKey" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "storage_task_shape" CHECK (num_nonnulls("storageKey", "resumeId", "versionId", "fileType") IN (0,4))
);
CREATE UNIQUE INDEX "StorageDeletionTask_storageKey_key" ON "StorageDeletionTask"("storageKey");
CREATE INDEX "StorageDeletionTask_dueAt_idx" ON "StorageDeletionTask"("dueAt");
CREATE INDEX "StorageDeletionTask_userId_idx" ON "StorageDeletionTask"("userId");

-- These best-effort writers may finish after the authenticated request has ended.
-- Synchronize with the explicit User FOR UPDATE lock in account erasure.
CREATE FUNCTION guard_erased_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM "User" WHERE id = NEW."userId" AND "deletedAt" IS NULL FOR KEY SHARE;
  IF FOUND THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'AiRequestLog' THEN
    NEW."userId" := NULL;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Workspace unavailable' USING ERRCODE = '23503';
END;
$$;

CREATE TRIGGER guard_notification BEFORE INSERT ON "Notification"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
CREATE TRIGGER guard_checkpoint BEFORE INSERT ON "AiTaskCheckpoint"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
CREATE TRIGGER guard_activity BEFORE INSERT ON "WorkspaceActivity"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
CREATE TRIGGER guard_notice BEFORE INSERT ON "GeminiQuotaNoticeLog"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
CREATE TRIGGER guard_interview_failure BEFORE INSERT ON "InterviewFailure"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
CREATE TRIGGER guard_ai_request BEFORE INSERT ON "AiRequestLog"
  FOR EACH ROW EXECUTE FUNCTION guard_erased_workspace();
