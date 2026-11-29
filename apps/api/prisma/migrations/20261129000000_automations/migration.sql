-- Additive phase 8 migration. Existing tables/data/constraints are preserved.
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "timezone" TEXT NOT NULL DEFAULT 'America/Bahia',
    "frequency" TEXT,
    "hour" INTEGER NOT NULL DEFAULT 8,
    "minute" INTEGER NOT NULL DEFAULT 0,
    "weekday" INTEGER NOT NULL DEFAULT 0,
    "accountId" TEXT,
    "conditions" JSONB NOT NULL,
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "AutomationEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "eventId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextRunAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseOwner" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "deadlineAt" TIMESTAMP(3),
    "result" JSONB,
    "lastError" TEXT,
    "approved" BOOLEAN,
    "finishedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationAttempt" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "steps" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AutomationAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationNotice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationNotice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AutomationUsage" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "enqueued" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AutomationUsage_pkey" PRIMARY KEY ("userId","day")
);

CREATE INDEX "AutomationRule_enabled_nextRunAt_idx" ON "AutomationRule"("enabled", "nextRunAt");

CREATE INDEX "AutomationRule_userId_trigger_enabled_idx" ON "AutomationRule"("userId", "trigger", "enabled");

CREATE UNIQUE INDEX "AutomationEvent_sourceKey_key" ON "AutomationEvent"("sourceKey");

CREATE INDEX "AutomationEvent_processedAt_createdAt_idx" ON "AutomationEvent"("processedAt", "createdAt");

CREATE INDEX "AutomationRun_status_nextRunAt_idx" ON "AutomationRun"("status", "nextRunAt");

CREATE INDEX "AutomationRun_userId_createdAt_idx" ON "AutomationRun"("userId", "createdAt");

CREATE UNIQUE INDEX "AutomationRun_ruleId_dedupeKey_key" ON "AutomationRun"("ruleId", "dedupeKey");

CREATE UNIQUE INDEX "AutomationAttempt_runId_number_key" ON "AutomationAttempt"("runId", "number");

CREATE UNIQUE INDEX "AutomationNotice_runId_key" ON "AutomationNotice"("runId");

CREATE INDEX "AutomationNotice_userId_readAt_createdAt_idx" ON "AutomationNotice"("userId", "readAt", "createdAt");

ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationEvent" ADD CONSTRAINT "AutomationEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "AutomationEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "AutomationAttempt" ADD CONSTRAINT "AutomationAttempt_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationNotice" ADD CONSTRAINT "AutomationNotice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationNotice" ADD CONSTRAINT "AutomationNotice_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AutomationUsage" ADD CONSTRAINT "AutomationUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "AutomationRun_one_running_per_user" ON "AutomationRun"("userId") WHERE status='RUNNING';
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_status_check" CHECK (status IN ('QUEUED','RUNNING','RETRY_WAIT','WAITING_APPROVAL','SUCCEEDED','SKIPPED','FAILED','CANCELLED','REJECTED'));
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_attempts_check" CHECK (attempts BETWEEN 0 AND 3);
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_kind_check" CHECK (
  (trigger='SCHEDULE' AND action IN ('EMAIL_DIGEST','WEEKLY_PLAN','CHECK_CONFLICTS') AND frequency IN ('DAILY','WEEKLY')) OR
  (trigger='GMAIL_DEADLINE' AND action='SUGGEST_TASK' AND frequency IS NULL) OR
  (trigger='CALENDAR_CHANGED' AND action='CHECK_CONFLICTS' AND frequency IS NULL)
);
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_clock_check" CHECK (hour BETWEEN 0 AND 23 AND minute BETWEEN 0 AND 59 AND weekday BETWEEN 0 AND 6);
ALTER TABLE "AutomationUsage" ADD CONSTRAINT "AutomationUsage_allowance_check" CHECK (enqueued BETWEEN 0 AND 100 AND attempts BETWEEN 0 AND 40);

-- Transactional outbox: metadata only. No historical backfill or provider call.
-- An event is committed together with the newly available analysis.
CREATE FUNCTION lifeflow_automation_gmail_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id TEXT;
BEGIN
  IF NEW."processingStatus"::text <> 'COMPLETED' OR NEW."deadlineAt" IS NULL OR NEW."contentHash" IS NULL OR NEW."analyzedHash" IS DISTINCT FROM NEW."contentHash" THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD."processingStatus"::text='COMPLETED' AND OLD."deadlineAt" IS NOT DISTINCT FROM NEW."deadlineAt" AND OLD."analyzedHash" IS NOT DISTINCT FROM NEW."analyzedHash" AND OLD."analysisVersion" IS NOT DISTINCT FROM NEW."analysisVersion" THEN RETURN NEW; END IF;
  END IF;
  SELECT "userId" INTO owner_id FROM "GmailAccount" WHERE id=NEW."gmailAccountId" AND "isActive";
  IF owner_id IS NULL OR NOT EXISTS(SELECT 1 FROM "AutomationRule" WHERE "userId"=owner_id AND enabled AND trigger='GMAIL_DEADLINE' AND ("accountId" IS NULL OR "accountId"=NEW."gmailAccountId")) THEN RETURN NEW; END IF;
  INSERT INTO "AutomationEvent"(id,"userId",kind,"sourceId","sourceKey","createdAt")
    VALUES(md5(random()::text || clock_timestamp()::text),owner_id,'GMAIL_DEADLINE',NEW.id,
    'gmail-deadline:' || NEW.id || ':' || md5(NEW."deadlineAt"::text || NEW."contentHash" || COALESCE(NEW."analysisVersion",'')),clock_timestamp())
    ON CONFLICT ("sourceKey") DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER lifeflow_automation_gmail_event AFTER INSERT OR UPDATE OF "processingStatus","deadlineAt","analyzedHash","analysisVersion" ON "GmailMessage" FOR EACH ROW EXECUTE FUNCTION lifeflow_automation_gmail_event();

CREATE FUNCTION lifeflow_automation_calendar_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id TEXT; source_id TEXT; unique_key TEXT;
BEGIN
  IF TG_TABLE_NAME='CalendarCollection' THEN
    IF NEW."syncedAt" IS NULL OR NEW."syncedAt" IS NOT DISTINCT FROM OLD."syncedAt" OR NOT NEW.enabled THEN RETURN NEW; END IF;
    SELECT "userId" INTO owner_id FROM "CalendarAccount" WHERE id=NEW."accountId" AND "isActive";
    source_id := NEW.id; unique_key := 'calendar-sync:' || NEW.id || ':' || NEW."syncedAt"::text;
  ELSE
    IF NEW.status <> 'SUCCEEDED' OR OLD.status='SUCCEEDED' THEN RETURN NEW; END IF;
    owner_id := NEW."userId"; source_id := NEW."calendarId"; unique_key := 'calendar-mutation:' || NEW.id;
  END IF;
  IF owner_id IS NULL OR NOT EXISTS(SELECT 1 FROM "AutomationRule" WHERE "userId"=owner_id AND enabled AND trigger='CALENDAR_CHANGED') THEN RETURN NEW; END IF;
  INSERT INTO "AutomationEvent"(id,"userId",kind,"sourceId","sourceKey","createdAt")
    VALUES(md5(random()::text || clock_timestamp()::text),owner_id,'CALENDAR_CHANGED',source_id,unique_key,clock_timestamp())
    ON CONFLICT ("sourceKey") DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER lifeflow_automation_calendar_sync AFTER UPDATE OF "syncedAt" ON "CalendarCollection" FOR EACH ROW EXECUTE FUNCTION lifeflow_automation_calendar_event();
CREATE TRIGGER lifeflow_automation_calendar_mutation AFTER UPDATE OF status ON "CalendarMutation" FOR EACH ROW EXECUTE FUNCTION lifeflow_automation_calendar_event();
