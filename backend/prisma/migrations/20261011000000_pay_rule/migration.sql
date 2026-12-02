-- How much a customer pays online before the order reaches the shop. Starts as before: the full price.
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "payRule" TEXT NOT NULL DEFAULT 'FULL';
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "payPercent" INTEGER NOT NULL DEFAULT 50;
