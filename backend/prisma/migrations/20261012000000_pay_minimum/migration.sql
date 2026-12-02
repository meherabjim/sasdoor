-- The smallest online payment the shop takes, in its own currency. 10 is what SSLCommerz needs in taka.
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "payMinimum" DECIMAL(12,2) NOT NULL DEFAULT 10;
