/**
 * Stripe Checkout. The customer pays on Stripe's own page (cards, Apple Pay, Google Pay).
 * Test or live is decided by the key itself: sk_test_… or sk_live_….
 */
import { gatewayCall } from "./http";

/** Stripe counts most currencies in cents, but these in whole units (stripe.com/docs/currencies). */
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const unitsOf = (currency: string) => (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100);

const API = "https://api.stripe.com/v1";

export interface StripeConfig { keyId: string; keySecret: string; sandbox: boolean }

const auth = (cfg: StripeConfig) => ({ Authorization: `Bearer ${cfg.keySecret}` });

export async function testStripe(cfg: StripeConfig) {
  const { status, body } = await gatewayCall(`${API}/balance`, { method: "GET", headers: auth(cfg) });
  if (status !== 200) throw new Error(`Stripe refused the secret key: ${body?.error?.message ?? status}`);
}

export async function createStripeSession(
  cfg: StripeConfig,
  p: { amount: number; currency: string; successUrl: string; cancelUrl: string; description: string; email?: string },
): Promise<{ id: string; url: string }> {
  const f = new URLSearchParams({
    mode: "payment",
    // Stripe swaps {CHECKOUT_SESSION_ID} for the real id; we look the payment up by our own ep anyway
    success_url: `${p.successUrl}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: p.cancelUrl,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": p.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(Math.round(p.amount * unitsOf(p.currency))),
    "line_items[0][price_data][product_data][name]": p.description,
  });
  if (p.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email)) f.set("customer_email", p.email);
  const { body } = await gatewayCall(`${API}/checkout/sessions`, { headers: auth(cfg), form: f.toString() });
  if (!body?.id || !body?.url) throw new Error(`Stripe did not start the payment: ${body?.error?.message ?? JSON.stringify(body).slice(0, 200)}`);
  return { id: body.id as string, url: body.url as string };
}

/** Where a checkout stands: paid, still open, or expired. */
export async function getStripeSession(cfg: StripeConfig, id: string): Promise<{ state: "paid" | "pending" | "failed"; amount: number; ref: string }> {
  const { status, body } = await gatewayCall(`${API}/checkout/sessions/${encodeURIComponent(id)}`, { method: "GET", headers: auth(cfg) });
  if (status !== 200) throw new Error(`Stripe: ${body?.error?.message ?? status}`);
  const state = body.payment_status === "paid" ? "paid" : body.status === "expired" ? "failed" : "pending";
  return { state, amount: Number(body.amount_total ?? 0) / unitsOf(String(body.currency ?? "")), ref: String(body.payment_intent ?? id) };
}
