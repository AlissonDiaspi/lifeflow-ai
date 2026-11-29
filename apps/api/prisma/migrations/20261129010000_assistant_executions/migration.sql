CREATE TABLE "ChatExecution" (
  id TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  "conversationId" TEXT REFERENCES "Conversation"(id) ON DELETE SET NULL,
  "requestKey" TEXT NOT NULL, "inputHash" TEXT NOT NULL, "inputText" TEXT,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK(status IN ('RUNNING','COMPLETED','PENDING_APPROVAL','FAILED')),
  response JSONB, trace JSONB NOT NULL DEFAULT '[]', "errorCode" TEXT,
  "deadlineAt" TIMESTAMP(3) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "finishedAt" TIMESTAMP(3),
  UNIQUE("userId","requestKey")
);
CREATE INDEX "ChatExecution_status_deadlineAt_idx" ON "ChatExecution"(status,"deadlineAt");
CREATE INDEX "ChatExecution_userId_createdAt_idx" ON "ChatExecution"("userId","createdAt");
CREATE UNIQUE INDEX "ChatExecution_one_active_conversation" ON "ChatExecution"("conversationId") WHERE status='RUNNING';
