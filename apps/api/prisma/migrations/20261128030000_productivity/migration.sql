ALTER TABLE "ToolApproval" ADD COLUMN "operationHash" TEXT;
CREATE TABLE "TaskCategory" (id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,name TEXT NOT NULL,"nameKey" TEXT NOT NULL,color TEXT,UNIQUE("userId","nameKey"));
CREATE TABLE "Routine" (id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,name TEXT NOT NULL,"isActive" BOOLEAN NOT NULL DEFAULT true,version INTEGER NOT NULL DEFAULT 1,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "Routine_userId_isActive_idx" ON "Routine"("userId","isActive");
CREATE TABLE "TaskSeries" (
 id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,"routineId" TEXT REFERENCES "Routine"(id) ON DELETE CASCADE,
 title TEXT NOT NULL,description TEXT,priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK(priority IN ('LOW','MEDIUM','HIGH','URGENT')),"categoryId" TEXT REFERENCES "TaskCategory"(id) ON DELETE SET NULL,"estimateMinutes" INTEGER NOT NULL DEFAULT 30 CHECK("estimateMinutes" BETWEEN 5 AND 480),"isPrivate" BOOLEAN NOT NULL DEFAULT false,
 frequency TEXT NOT NULL CHECK(frequency IN ('DAILY','WEEKLY','MONTHLY')),"interval" INTEGER NOT NULL DEFAULT 1 CHECK("interval" BETWEEN 1 AND 365),timezone TEXT NOT NULL DEFAULT 'America/Bahia',weekdays INTEGER[] NOT NULL DEFAULT '{}',"startsAt" TIMESTAMP(3) NOT NULL,"until" TIMESTAMP(3),"nextOccurrenceAt" TIMESTAMP(3),"reminderMinutesBefore" INTEGER,"isActive" BOOLEAN NOT NULL DEFAULT true,version INTEGER NOT NULL DEFAULT 1,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "TaskSeries_isActive_nextOccurrenceAt_idx" ON "TaskSeries"("isActive","nextOccurrenceAt");
CREATE INDEX "TaskSeries_userId_routineId_idx" ON "TaskSeries"("userId","routineId");
CREATE TABLE "Task" (
 id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,title TEXT NOT NULL,description TEXT,priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK(priority IN ('LOW','MEDIUM','HIGH','URGENT')),status TEXT NOT NULL DEFAULT 'TODO' CHECK(status IN ('TODO','IN_PROGRESS','DONE','CANCELLED')),
 "categoryId" TEXT REFERENCES "TaskCategory"(id) ON DELETE SET NULL,"parentId" TEXT REFERENCES "Task"(id) ON DELETE RESTRICT,"dueAt" TIMESTAMP(3),"remindAt" TIMESTAMP(3),"reminderSentAt" TIMESTAMP(3),"completedAt" TIMESTAMP(3),"estimateMinutes" INTEGER NOT NULL DEFAULT 30 CHECK("estimateMinutes" BETWEEN 5 AND 480),"isPrivate" BOOLEAN NOT NULL DEFAULT false,version INTEGER NOT NULL DEFAULT 1,
 "sourceKind" TEXT,"sourceId" TEXT,"sourceReference" TEXT,"sourceVersion" TEXT,"sourceKey" TEXT,"seriesId" TEXT REFERENCES "TaskSeries"(id) ON DELETE SET NULL,"occurrenceAt" TIMESTAMP(3),"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("userId","sourceKey"),UNIQUE("seriesId","occurrenceAt")
);
CREATE INDEX "Task_userId_status_dueAt_idx" ON "Task"("userId",status,"dueAt");
CREATE INDEX "Task_remindAt_reminderSentAt_idx" ON "Task"("remindAt","reminderSentAt");
CREATE TABLE "TaskEvent" (id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,"taskRef" TEXT NOT NULL,action TEXT NOT NULL,"changedFields" TEXT[] NOT NULL DEFAULT '{}',origin TEXT NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "TaskEvent_userId_createdAt_idx" ON "TaskEvent"("userId","createdAt");
CREATE INDEX "TaskEvent_userId_taskRef_idx" ON "TaskEvent"("userId","taskRef");
CREATE TABLE "TaskNotification" (id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,"taskId" TEXT NOT NULL REFERENCES "Task"(id) ON DELETE CASCADE,"dedupeKey" TEXT NOT NULL UNIQUE,kind TEXT NOT NULL DEFAULT 'TASK_REMINDER',"readAt" TIMESTAMP(3),"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "TaskNotification_userId_readAt_createdAt_idx" ON "TaskNotification"("userId","readAt","createdAt");
CREATE TABLE "ProductivitySettings" ("userId" TEXT PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,timezone TEXT NOT NULL DEFAULT 'America/Bahia',"workStart" TEXT NOT NULL DEFAULT '09:00',"workEnd" TEXT NOT NULL DEFAULT '17:00',workdays INTEGER[] NOT NULL DEFAULT '{1,2,3,4,5}',"dailyMinutes" INTEGER NOT NULL DEFAULT 240 CHECK("dailyMinutes" BETWEEN 15 AND 720));
CREATE TABLE "TaskCommandReceipt" ("approvalId" TEXT PRIMARY KEY REFERENCES "ToolApproval"(id) ON DELETE CASCADE,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,"toolName" TEXT NOT NULL,"argumentsHash" TEXT NOT NULL,result JSONB NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "TaskCommandReceipt_userId_createdAt_idx" ON "TaskCommandReceipt"("userId","createdAt");
