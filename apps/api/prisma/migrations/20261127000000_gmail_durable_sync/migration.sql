ALTER TABLE "GmailMessage"
  ADD COLUMN "syncGeneration" TEXT,
  ADD COLUMN "contentHash" TEXT;

ALTER TABLE "GmailSyncState"
  ADD COLUMN "bootstrapGeneration" TEXT,
  ADD COLUMN "cleanupPending" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pendingMessageIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "pendingPageReady" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pendingNextPageToken" TEXT,
  ADD COLUMN "pendingHistoryId" TEXT,
  ADD COLUMN "historyStartId" TEXT,
  ADD COLUMN "historyPageToken" TEXT,
  ADD COLUMN "syncRequested" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "batchSize" INTEGER NOT NULL DEFAULT 50,
  ADD COLUMN "nextRunAt" TIMESTAMP(3),
  ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "recoveryCount" INTEGER NOT NULL DEFAULT 0;

-- A versão anterior não possuía marca de varredura. Reinicia somente o
-- checkpoint desses bootstraps, preservando todas as mensagens e dados de IA.
UPDATE "GmailSyncState"
SET "bootstrapStatus" = 'NOT_STARTED', "bootstrapPageToken" = NULL,
    "bootstrapHistoryId" = NULL, "bootstrapStartedAt" = NULL
WHERE "bootstrapStatus" IN ('IN_PROGRESS', 'AWAITING_RECONCILIATION');

CREATE INDEX "GmailMessage_gmailAccountId_syncGeneration_idx"
  ON "GmailMessage"("gmailAccountId", "syncGeneration");
CREATE INDEX "GmailSyncState_syncRequested_nextRunAt_idx"
  ON "GmailSyncState"("syncRequested", "nextRunAt");
