ALTER TABLE "GmailMessage"
  ADD COLUMN "analysis" JSONB, ADD COLUMN "analysisVersion" TEXT,
  ADD COLUMN "analyzedHash" TEXT, ADD COLUMN "requiresReply" BOOLEAN;
CREATE TABLE "GmailWorkJob" (
  "id" TEXT PRIMARY KEY, "messageId" TEXT NOT NULL REFERENCES "GmailMessage"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL, "contentHash" TEXT NOT NULL, "version" TEXT NOT NULL,
  "status" "GmailProcessingStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0, "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ownerId" TEXT, "leaseExpiresAt" TIMESTAMP(3), "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "GmailWorkJob_messageId_kind_key" ON "GmailWorkJob"("messageId", "kind");
CREATE INDEX "GmailWorkJob_status_availableAt_idx" ON "GmailWorkJob"("status", "availableAt");
CREATE TABLE "GmailAiUsage" (
  "id" TEXT PRIMARY KEY, "gmailAccountId" TEXT NOT NULL REFERENCES "GmailAccount"("id") ON DELETE CASCADE,
  "day" TEXT NOT NULL, "reservedCalls" INTEGER NOT NULL DEFAULT 0,
  "inputTokens" INTEGER NOT NULL DEFAULT 0, "outputTokens" INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX "GmailAiUsage_gmailAccountId_day_key" ON "GmailAiUsage"("gmailAccountId", "day");
