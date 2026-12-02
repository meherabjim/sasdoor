-- The wastage each order was worked out with. Old orders keep NULL: their wastage was the default of the day.
ALTER TABLE "Estimate" ADD COLUMN IF NOT EXISTS "wastagePercent" DECIMAL(6,2);
