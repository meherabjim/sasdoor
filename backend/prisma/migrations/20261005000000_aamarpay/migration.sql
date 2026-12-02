-- aamarPay (Bangladesh: bKash, Nagad, Rocket, cards). Off, in test mode, with aamarPay's public test store filled in.
INSERT INTO "PaymentGateway" ("id", "displayName", "enabled", "sandbox", "keyId", "keySecret", "currency", "bdtPerUnit", "countries", "sortOrder")
VALUES ('aamarpay', 'aamarPay', false, true, 'aamarpaytest', 'dbb74894e82415a2f7ff0ec3a97e4183', 'BDT', 1, ARRAY[]::TEXT[], 2)
ON CONFLICT ("id") DO NOTHING;

-- make room: the two Bangladeshi gateways first, then the foreign ones (only where the shop has not reordered them)
UPDATE "PaymentGateway" SET "sortOrder" = 3 WHERE "id" = 'paypal'   AND "sortOrder" = 2;
UPDATE "PaymentGateway" SET "sortOrder" = 4 WHERE "id" = 'razorpay' AND "sortOrder" = 3;
UPDATE "PaymentGateway" SET "sortOrder" = 5 WHERE "id" = 'stripe'   AND "sortOrder" = 4;
