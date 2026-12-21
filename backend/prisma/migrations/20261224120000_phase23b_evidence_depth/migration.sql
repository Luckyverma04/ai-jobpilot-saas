ALTER TABLE "ProjectRepository" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'PUBLIC', ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'GITHUB_PUBLIC';
CREATE INDEX "Application_userId_createdAt_idx" ON "Application" ("userId","createdAt");
CREATE TABLE "GitHubConnection" (
 "userId" UUID PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "generation" UUID NOT NULL, "access" TEXT NOT NULL, "refresh" TEXT, "expiresAt" TIMESTAMP(3), "refreshUntil" TIMESTAMP(3),
 "needsReauth" BOOLEAN NOT NULL DEFAULT false, "refreshingUntil" TIMESTAMP(3), "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "GitHubAuthState" (
 "userId" UUID PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "digest" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL
);
