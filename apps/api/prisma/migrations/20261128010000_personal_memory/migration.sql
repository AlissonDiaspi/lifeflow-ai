CREATE TABLE "MemorySettings" (
 "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE,
 "enabled" BOOLEAN NOT NULL DEFAULT true,
 "automaticCapture" BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE "PersonalMemory" (
 "id" TEXT PRIMARY KEY,
 "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
 "kind" TEXT NOT NULL CHECK ("kind" IN ('FACT','PREFERENCE','EPISODE','SUMMARY')),
 "key" TEXT NOT NULL,
 "content" TEXT NOT NULL,
 "contentHash" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'ACTIVE' CHECK ("status" IN ('ACTIVE','CONFLICT','SUPERSEDED')),
 "importance" DOUBLE PRECISION NOT NULL DEFAULT 0.5 CHECK ("importance" BETWEEN 0 AND 1),
 "isPrivate" BOOLEAN NOT NULL DEFAULT false,
 "source" TEXT NOT NULL DEFAULT 'MANUAL',
 "sourceConversationId" TEXT,
 "conflictsWithId" TEXT,
 "version" INTEGER NOT NULL DEFAULT 1,
 "expiresAt" TIMESTAMP(3),
 "embedding" vector(768),
 "embeddingModel" TEXT,
 "embeddedHash" TEXT,
 "indexError" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PersonalMemory_userId_status_updatedAt_idx" ON "PersonalMemory"("userId","status","updatedAt");
CREATE INDEX "PersonalMemory_userId_contentHash_idx" ON "PersonalMemory"("userId","contentHash");
CREATE INDEX "PersonalMemory_expiresAt_idx" ON "PersonalMemory"("expiresAt");
CREATE UNIQUE INDEX "PersonalMemory_active_key" ON "PersonalMemory"("userId","key") WHERE "status"='ACTIVE';
CREATE INDEX "PersonalMemory_text_idx" ON "PersonalMemory" USING GIN (to_tsvector('portuguese',"content"));
CREATE INDEX "PersonalMemory_embedding_idx" ON "PersonalMemory" USING hnsw ("embedding" vector_cosine_ops);
