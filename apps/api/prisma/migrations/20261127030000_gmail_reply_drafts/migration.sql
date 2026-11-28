CREATE TABLE "GmailReplyDraft" (
  id TEXT PRIMARY KEY, "gmailAccountId" TEXT NOT NULL REFERENCES "GmailAccount"(id) ON DELETE CASCADE,
  "replyToMessageId" TEXT, "toAddress" TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  "contentHash" TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'DRAFT', "providerMessageId" TEXT,
  "lastError" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "GmailReplyDraft_gmailAccountId_status_idx" ON "GmailReplyDraft"("gmailAccountId",status);
