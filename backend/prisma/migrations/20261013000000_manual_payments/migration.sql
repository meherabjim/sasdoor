-- The admin may record money received outside the website against an invoice number. Off until turned on.
ALTER TABLE "Setting" ADD COLUMN IF NOT EXISTS "manualPayments" BOOLEAN NOT NULL DEFAULT false;
