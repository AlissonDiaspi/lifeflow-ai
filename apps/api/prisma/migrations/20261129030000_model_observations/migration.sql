-- No prompts, user content, account IDs, credentials or tool arguments.
CREATE TABLE "ModelObservation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ,
    "operation" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "executionId" TEXT,
    "releaseVersion" TEXT NOT NULL,
    "artifactHash" TEXT NOT NULL,
    "configHash" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    CONSTRAINT "ModelObservation_status_check" CHECK ("status" IN ('STARTED','RETURNED','FAILED','CANCELLED'))
);
CREATE INDEX "ModelObservation_createdAt_idx" ON "ModelObservation" ("createdAt");
CREATE INDEX "ModelObservation_model_operation_createdAt_idx" ON "ModelObservation" ("model", "operation", "createdAt");
CREATE INDEX "ModelObservation_executionId_idx" ON "ModelObservation" ("executionId");
