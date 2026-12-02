-- A website order that must be paid online before the shop sees it. Existing rows are not affected.
ALTER TABLE "Estimate" ADD COLUMN "payFirst" BOOLEAN NOT NULL DEFAULT false;
