-- The photo or design file an uploaded carving was made from. Older carvings have none.
ALTER TABLE "DoorDesign" ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT;
