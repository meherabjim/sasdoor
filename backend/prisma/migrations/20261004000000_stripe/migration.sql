-- Stripe as a fourth gateway, off until the shop adds its keys. The rate is a placeholder to set before turning it on.
INSERT INTO "PaymentGateway" ("id", "displayName", "enabled", "sandbox", "currency", "bdtPerUnit", "countries", "sortOrder")
VALUES ('stripe', 'Stripe', false, true, 'USD', 120, ARRAY[]::TEXT[], 4)
ON CONFLICT ("id") DO NOTHING;
