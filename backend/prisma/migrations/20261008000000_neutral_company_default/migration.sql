-- A fresh install starts with a neutral name, not this shop's; the owner sets the real one on the
-- Company page (the admin is sent there until they do). Existing sites keep the name they have.
ALTER TABLE "Setting" ALTER COLUMN "companyName" SET DEFAULT 'My Company';
