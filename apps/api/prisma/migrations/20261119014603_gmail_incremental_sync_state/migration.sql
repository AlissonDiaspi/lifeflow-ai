/*
  Warnings:

  - A unique constraint covering the columns `[lockOwnerId]` on the table `GmailSyncState` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "GmailBootstrapStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED');

-- AlterTable
ALTER TABLE "GmailSyncState" ADD COLUMN     "bootstrapCompletedAt" TIMESTAMP(3),
ADD COLUMN     "bootstrapHistoryId" TEXT,
ADD COLUMN     "bootstrapPageToken" TEXT,
ADD COLUMN     "bootstrapStartedAt" TIMESTAMP(3),
ADD COLUMN     "bootstrapStatus" "GmailBootstrapStatus" NOT NULL DEFAULT 'NOT_STARTED',
ADD COLUMN     "lockOwnerId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "GmailSyncState_lockOwnerId_key" ON "GmailSyncState"("lockOwnerId");

-- CreateIndex
CREATE INDEX "GmailSyncState_bootstrapStatus_idx" ON "GmailSyncState"("bootstrapStatus");
