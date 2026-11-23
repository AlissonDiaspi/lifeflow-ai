-- CreateEnum
CREATE TYPE "GmailMessageCategory" AS ENUM ('UNCLASSIFIED', 'PRIMARY', 'WORK', 'PERSONAL', 'FINANCE', 'PROMOTIONS', 'SOCIAL', 'SPAM', 'OTHER');

-- CreateEnum
CREATE TYPE "GmailMessagePriority" AS ENUM ('UNCLASSIFIED', 'LOW', 'MEDIUM', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "GmailProcessingStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "GmailSyncStatus" AS ENUM ('IDLE', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "GmailThread" (
    "id" TEXT NOT NULL,
    "gmailAccountId" TEXT NOT NULL,
    "gmailThreadId" TEXT NOT NULL,
    "subject" TEXT,
    "snippet" TEXT,
    "lastMessageAt" TIMESTAMP(3),
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "isUnread" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GmailMessage" (
    "id" TEXT NOT NULL,
    "gmailAccountId" TEXT NOT NULL,
    "gmailThreadId" TEXT,
    "gmailMessageId" TEXT NOT NULL,
    "internetMessageId" TEXT,
    "subject" TEXT,
    "fromAddress" TEXT,
    "fromName" TEXT,
    "toAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ccAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bccAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "replyToAddress" TEXT,
    "snippet" TEXT,
    "bodyText" TEXT,
    "bodyHtml" TEXT,
    "labelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "gmailHistoryId" TEXT,
    "internalDate" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "sizeEstimate" INTEGER,
    "hasAttachments" BOOLEAN NOT NULL DEFAULT false,
    "isUnread" BOOLEAN NOT NULL DEFAULT false,
    "isStarred" BOOLEAN NOT NULL DEFAULT false,
    "isImportant" BOOLEAN NOT NULL DEFAULT false,
    "category" "GmailMessageCategory" NOT NULL DEFAULT 'UNCLASSIFIED',
    "priority" "GmailMessagePriority" NOT NULL DEFAULT 'UNCLASSIFIED',
    "processingStatus" "GmailProcessingStatus" NOT NULL DEFAULT 'PENDING',
    "aiSummary" TEXT,
    "requiresAction" BOOLEAN,
    "actionDescription" TEXT,
    "deadlineAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "processingError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GmailSyncState" (
    "id" TEXT NOT NULL,
    "gmailAccountId" TEXT NOT NULL,
    "lastHistoryId" TEXT,
    "status" "GmailSyncStatus" NOT NULL DEFAULT 'IDLE',
    "lastSyncStartedAt" TIMESTAMP(3),
    "lastSyncCompletedAt" TIMESTAMP(3),
    "lastSuccessfulSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "totalMessagesSynced" INTEGER NOT NULL DEFAULT 0,
    "lastSyncMessageCount" INTEGER NOT NULL DEFAULT 0,
    "lockExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GmailSyncState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GmailThread_gmailAccountId_lastMessageAt_idx" ON "GmailThread"("gmailAccountId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "GmailThread_gmailAccountId_isUnread_idx" ON "GmailThread"("gmailAccountId", "isUnread");

-- CreateIndex
CREATE UNIQUE INDEX "GmailThread_gmailAccountId_gmailThreadId_key" ON "GmailThread"("gmailAccountId", "gmailThreadId");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailAccountId_receivedAt_idx" ON "GmailMessage"("gmailAccountId", "receivedAt");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailAccountId_isUnread_idx" ON "GmailMessage"("gmailAccountId", "isUnread");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailAccountId_category_idx" ON "GmailMessage"("gmailAccountId", "category");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailAccountId_priority_idx" ON "GmailMessage"("gmailAccountId", "priority");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailAccountId_processingStatus_idx" ON "GmailMessage"("gmailAccountId", "processingStatus");

-- CreateIndex
CREATE INDEX "GmailMessage_gmailThreadId_idx" ON "GmailMessage"("gmailThreadId");

-- CreateIndex
CREATE INDEX "GmailMessage_deadlineAt_idx" ON "GmailMessage"("deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "GmailMessage_gmailAccountId_gmailMessageId_key" ON "GmailMessage"("gmailAccountId", "gmailMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "GmailSyncState_gmailAccountId_key" ON "GmailSyncState"("gmailAccountId");

-- CreateIndex
CREATE INDEX "GmailSyncState_status_idx" ON "GmailSyncState"("status");

-- CreateIndex
CREATE INDEX "GmailSyncState_lastSuccessfulSyncAt_idx" ON "GmailSyncState"("lastSuccessfulSyncAt");

-- AddForeignKey
ALTER TABLE "GmailThread" ADD CONSTRAINT "GmailThread_gmailAccountId_fkey" FOREIGN KEY ("gmailAccountId") REFERENCES "GmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailMessage" ADD CONSTRAINT "GmailMessage_gmailAccountId_fkey" FOREIGN KEY ("gmailAccountId") REFERENCES "GmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailMessage" ADD CONSTRAINT "GmailMessage_gmailThreadId_fkey" FOREIGN KEY ("gmailThreadId") REFERENCES "GmailThread"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GmailSyncState" ADD CONSTRAINT "GmailSyncState_gmailAccountId_fkey" FOREIGN KEY ("gmailAccountId") REFERENCES "GmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
