CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE TABLE "GmailEmbeddingChunk" (
  id TEXT PRIMARY KEY, "messageId" TEXT NOT NULL REFERENCES "GmailMessage"(id) ON DELETE CASCADE,
  "contentHash" TEXT NOT NULL, ordinal INTEGER NOT NULL, text TEXT NOT NULL,
  model TEXT NOT NULL, embedding public.vector(768) NOT NULL
);
CREATE UNIQUE INDEX "GmailEmbeddingChunk_messageId_ordinal_key" ON "GmailEmbeddingChunk"("messageId", ordinal);
CREATE INDEX "GmailEmbeddingChunk_messageId_contentHash_idx" ON "GmailEmbeddingChunk"("messageId", "contentHash");
CREATE INDEX "GmailEmbeddingChunk_embedding_hnsw_idx" ON "GmailEmbeddingChunk"
  USING hnsw (embedding public.vector_cosine_ops);
CREATE INDEX "GmailMessage_search_gin_idx" ON "GmailMessage" USING gin (
  to_tsvector('portuguese', coalesce(subject,'') || ' ' || coalesce("bodyText",'') || ' ' || coalesce(snippet,''))
);
