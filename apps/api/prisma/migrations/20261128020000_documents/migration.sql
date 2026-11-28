CREATE TABLE "Document" (
 id TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 title TEXT NOT NULL,"currentVersion" INTEGER NOT NULL DEFAULT 1,"deletedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Document_userId_deletedAt_updatedAt_idx" ON "Document"("userId","deletedAt","updatedAt");
CREATE TABLE "DocumentRevision" (
 id TEXT PRIMARY KEY,"documentId" TEXT NOT NULL REFERENCES "Document"(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,filename TEXT NOT NULL,format TEXT NOT NULL CHECK (format IN ('txt','md','pdf','docx')),
 "byteSize" INTEGER NOT NULL CHECK ("byteSize">0 AND "byteSize"<=10485760),"storageKey" TEXT NOT NULL UNIQUE,
 "contentHash" TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'UPLOADED',text TEXT,metadata JSONB,summary JSONB,analysis JSONB,"lastError" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DocumentRevision_documentId_version_key" UNIQUE ("documentId",version)
);
CREATE TABLE "DocumentChunk" (
 id TEXT PRIMARY KEY,"revisionId" TEXT NOT NULL REFERENCES "DocumentRevision"(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,location TEXT NOT NULL,text TEXT NOT NULL,"contentHash" TEXT NOT NULL,
 embedding public.vector(768),"embeddingModel" TEXT,
 CONSTRAINT "DocumentChunk_revisionId_ordinal_key" UNIQUE ("revisionId",ordinal)
);
CREATE INDEX "DocumentChunk_text_idx" ON "DocumentChunk" USING GIN (to_tsvector('portuguese',text));
CREATE INDEX "DocumentChunk_embedding_idx" ON "DocumentChunk" USING hnsw (embedding public.vector_cosine_ops);
CREATE TABLE "DocumentJob" (
 id TEXT PRIMARY KEY,"documentId" TEXT NOT NULL REFERENCES "Document"(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,kind TEXT NOT NULL CHECK (kind IN ('EXTRACT','INDEX','PURGE')),
 status TEXT NOT NULL DEFAULT 'PENDING',attempts INTEGER NOT NULL DEFAULT 0,"availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "ownerId" TEXT,"leaseExpiresAt" TIMESTAMP(3),"lastError" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DocumentJob_documentId_version_kind_key" UNIQUE ("documentId",version,kind)
);
CREATE INDEX "DocumentJob_status_kind_availableAt_idx" ON "DocumentJob"(status,kind,"availableAt");
