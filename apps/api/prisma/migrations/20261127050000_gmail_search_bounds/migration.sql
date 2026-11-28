-- Bound full-text indexing so an unusually large email cannot prevent ingestion.
DROP INDEX "GmailMessage_search_gin_idx";
CREATE INDEX "GmailMessage_search_gin_idx" ON "GmailMessage" USING gin (
  to_tsvector('portuguese',
    left(coalesce(subject,''),1000) || ' ' ||
    left(coalesce("bodyText",''),32000) || ' ' ||
    left(coalesce(snippet,''),2000))
);
