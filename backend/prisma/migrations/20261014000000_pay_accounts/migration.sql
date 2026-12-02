-- The shop's own accounts (bKash, Nagad, bank…) customers can send money to. Empty until the shop adds one.
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "payAccounts" JSONB NOT NULL DEFAULT '[]';
-- payments a customer says they sent to one of those accounts, waiting for the shop to check, are looked up by state
CREATE INDEX IF NOT EXISTS "EstimatePayment_gatewayStatus_idx" ON "EstimatePayment" ("gatewayStatus");
