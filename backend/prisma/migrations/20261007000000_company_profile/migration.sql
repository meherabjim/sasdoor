-- Everything that makes the site one company's: currency, contact email, the language a
-- new visitor sees first, and whether the first-run setup has been done.
ALTER TABLE "Setting" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'BDT';
ALTER TABLE "Setting" ADD COLUMN "companyEmail" TEXT;
ALTER TABLE "Setting" ADD COLUMN "defaultLanguage" TEXT NOT NULL DEFAULT 'en';
ALTER TABLE "Setting" ADD COLUMN "setupDone" BOOLEAN NOT NULL DEFAULT false;
-- a site already running has been set up by hand: do not send its admin to the setup page
UPDATE "Setting" SET "setupDone" = true;
