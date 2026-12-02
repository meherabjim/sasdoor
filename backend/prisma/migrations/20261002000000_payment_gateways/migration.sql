-- Online-payment fields on EstimatePayment (all optional, existing rows untouched)
ALTER TABLE "EstimatePayment" ADD COLUMN "gatewayName"   TEXT;
ALTER TABLE "EstimatePayment" ADD COLUMN "gatewayRef"    TEXT;
ALTER TABLE "EstimatePayment" ADD COLUMN "gatewayStatus" TEXT;

-- Payment-gateway configuration
CREATE TABLE "PaymentGateway" (
  "id"          TEXT           NOT NULL,
  "displayName" TEXT           NOT NULL,
  "enabled"     BOOLEAN        NOT NULL DEFAULT false,
  "sandbox"     BOOLEAN        NOT NULL DEFAULT true,
  "keyId"       TEXT,
  "keySecret"   TEXT,
  "currency"    TEXT           NOT NULL DEFAULT 'BDT',
  "bdtPerUnit"  DECIMAL(12,4)  NOT NULL DEFAULT 1,
  "countries"   TEXT[]         NOT NULL DEFAULT ARRAY[]::TEXT[],
  "sortOrder"   INTEGER        NOT NULL DEFAULT 0,
  "updatedAt"   TIMESTAMP(3)   NOT NULL DEFAULT NOW(),
  CONSTRAINT "PaymentGateway_pkey" PRIMARY KEY ("id")
);

-- Three gateways, all OFF until the shop adds keys. The exchange rates are placeholders:
-- the shop must set the real rate before turning a foreign-currency gateway on.
INSERT INTO "PaymentGateway" ("id", "displayName", "enabled", "sandbox", "currency", "bdtPerUnit", "countries", "sortOrder") VALUES
  ('shurjopay', 'ShurjoPay',      false, true, 'BDT', 1,   ARRAY['BD'],     1),
  ('paypal',    'PayPal',         false, true, 'USD', 120, ARRAY[]::TEXT[], 2),
  ('razorpay',  'Reasonable Pay', false, true, 'INR', 1.4, ARRAY['IN'],     3);
