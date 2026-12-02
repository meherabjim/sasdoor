-- The shop's country and the time zone its dates and daily reports use.
ALTER TABLE "Setting" ADD COLUMN "shopCountry" TEXT NOT NULL DEFAULT 'BD';
ALTER TABLE "Setting" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'Asia/Dhaka';
