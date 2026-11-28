ALTER TABLE "GmailMessage" ADD COLUMN "actionResolvedAt" TIMESTAMP(3);
CREATE TABLE "GmailDigestSchedule" (
  id TEXT PRIMARY KEY, "gmailAccountId" TEXT NOT NULL REFERENCES "GmailAccount"(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false, hour INTEGER NOT NULL DEFAULT 8,
  timezone TEXT NOT NULL DEFAULT 'America/Bahia', frequency TEXT NOT NULL DEFAULT 'daily',
  weekday INTEGER NOT NULL DEFAULT 0, "lastCheckedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "GmailDigestSchedule_gmailAccountId_key" ON "GmailDigestSchedule"("gmailAccountId");
CREATE TABLE "GmailDigest" (
  id TEXT PRIMARY KEY, "gmailAccountId" TEXT NOT NULL REFERENCES "GmailAccount"(id) ON DELETE CASCADE,
  "periodKey" TEXT NOT NULL, payload JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "GmailDigest_gmailAccountId_periodKey_key" ON "GmailDigest"("gmailAccountId","periodKey");
CREATE INDEX "GmailDigest_gmailAccountId_createdAt_idx" ON "GmailDigest"("gmailAccountId","createdAt");
