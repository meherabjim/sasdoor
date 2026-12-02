-- Cash on delivery: the shop can offer it (off until turned on), and an order remembers that the customer chose it.
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "cashOnDelivery" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Estimate" ADD COLUMN IF NOT EXISTS "cashOnDelivery" BOOLEAN NOT NULL DEFAULT false;
