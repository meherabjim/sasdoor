-- SSLCommerz (Bangladesh: bKash, Nagad, Rocket, Upay, cards, banks). Off and in test mode, no keys:
-- the shop enters its own Store ID and Store password from SSLCommerz.
INSERT INTO "PaymentGateway" ("id", "displayName", "enabled", "sandbox", "keyId", "keySecret", "currency", "bdtPerUnit", "countries", "sortOrder", "updatedAt")
VALUES ('sslcommerz', 'SSLCommerz', false, true, NULL, NULL, 'BDT', 1, ARRAY['BD']::TEXT[], 2, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
