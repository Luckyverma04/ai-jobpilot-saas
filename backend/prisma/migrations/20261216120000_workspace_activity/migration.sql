CREATE TABLE "WorkspaceActivity" (
"id" UUID PRIMARY KEY,
"userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"route" VARCHAR(32) NOT NULL,
"action" VARCHAR(32) NOT NULL,
"device" VARCHAR(12) NOT NULL,
"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "WorkspaceActivity_userId_createdAt_idx" ON "WorkspaceActivity"("userId","createdAt");
CREATE INDEX "WorkspaceActivity_createdAt_idx" ON "WorkspaceActivity"("createdAt");
