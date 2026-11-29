-- Distinguish a recovering worker from an old process for the same request.
-- The database default also keeps rolling restarts compatible with the prior client.
ALTER TABLE "ChatExecution" ADD COLUMN "leaseOwner" TEXT NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text);
