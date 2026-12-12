-- Add lease ownership fencing columns for distributed atomic reservation safety
ALTER TABLE "publication_ledger"
  ADD COLUMN IF NOT EXISTS "leaseOwnerId" TEXT,
  ADD COLUMN IF NOT EXISTS "leaseToken" TEXT,
  ADD COLUMN IF NOT EXISTS "fencingVersion" INTEGER NOT NULL DEFAULT 1;
