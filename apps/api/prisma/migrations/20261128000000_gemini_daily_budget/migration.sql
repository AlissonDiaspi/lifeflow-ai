CREATE TABLE "GeminiDailyUsage" (
  "scope" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "calls" INTEGER NOT NULL DEFAULT 0 CHECK ("calls" >= 0),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GeminiDailyUsage_pkey" PRIMARY KEY ("scope", "day")
);
