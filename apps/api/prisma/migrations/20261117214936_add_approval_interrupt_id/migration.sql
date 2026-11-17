/*
  Warnings:

  - A unique constraint covering the columns `[interruptId]` on the table `ToolApproval` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `interruptId` to the `ToolApproval` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "ToolApproval" ADD COLUMN     "interruptId" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "ToolApproval_interruptId_key" ON "ToolApproval"("interruptId");
