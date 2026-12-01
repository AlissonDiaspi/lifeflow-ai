CREATE TABLE "IntegrationFence" (
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "provider" TEXT NOT NULL CHECK ("provider" IN ('gmail','calendar')),
  "epoch" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("userId","provider")
);
ALTER TABLE "GmailOAuthState" ADD COLUMN "epoch" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CalendarOAuthState" ADD COLUMN "epoch" INTEGER NOT NULL DEFAULT 0;
