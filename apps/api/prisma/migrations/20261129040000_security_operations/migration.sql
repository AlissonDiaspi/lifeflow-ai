CREATE TABLE "SecurityAudit" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT REFERENCES "User"("id") ON DELETE SET NULL,
  "requestId" TEXT NOT NULL, "route" TEXT NOT NULL, "method" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'STARTED', "httpStatus" INTEGER,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "completedAt" TIMESTAMPTZ
);
CREATE INDEX "SecurityAudit_createdAt_idx" ON "SecurityAudit"("createdAt");
CREATE INDEX "SecurityAudit_userId_createdAt_idx" ON "SecurityAudit"("userId","createdAt");
CREATE TABLE "HttpRateLimit" (
  "key" TEXT PRIMARY KEY, "hits" INTEGER NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL, "blockedUntil" TIMESTAMPTZ
);
CREATE INDEX "HttpRateLimit_expiresAt_idx" ON "HttpRateLimit"("expiresAt");
CREATE TABLE "AccountDeletion" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL UNIQUE,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMPTZ NOT NULL, "leaseOwner" TEXT, "leaseUntil" TIMESTAMPTZ,
  "lastError" TEXT, "remoteRevocation" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "completedAt" TIMESTAMPTZ
);
CREATE INDEX "AccountDeletion_status_availableAt_idx" ON "AccountDeletion"("status","availableAt");
CREATE INDEX "Session_userId_revokedAt_expiresAt_idx" ON "Session"("userId","revokedAt","expiresAt");
