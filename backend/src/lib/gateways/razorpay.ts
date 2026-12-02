/**
 * Razorpay Orders API.
 * Docs: https://razorpay.com/docs/payments/server-integration/nodejs/payment-gateway/build-integration/
 * This is "Reasonable Pay" in the admin UI — admin can rename it.
 */

import { createHmac, timingSafeEqual } from "crypto";
import { gatewayCall } from "./http";

const LIVE_URL = "https://api.razorpay.com/v1";

export interface RazorpayConfig {
  keyId: string;    // Key ID (rzp_live_xxx or rzp_test_xxx)
  keySecret: string;
  sandbox: boolean;  // ignored — Razorpay uses test keys (rzp_test_*) for sandbox
}

export async function createRazorpayOrder(
  cfg: RazorpayConfig,
  p: { amount: number; currency: string; receiptId: string; description: string },
): Promise<{ orderId: string; amount: number; currency: string; keyId: string }> {
  const { body } = await gatewayCall(`${LIVE_URL}/orders`, {
    headers: { Authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}` },
    json: { amount: Math.round(p.amount * 100), currency: p.currency, receipt: p.receiptId, notes: { description: p.description } },
  });
  if (!body?.id) throw new Error(`Razorpay did not start the payment: ${body?.error?.description ?? JSON.stringify(body).slice(0, 200)}`);
  return { orderId: body.id as string, amount: Number(body.amount), currency: String(body.currency), keyId: cfg.keyId };
}

/** Admin's "Test connection": listing one order needs valid keys and nothing else. */
export async function testRazorpay(cfg: RazorpayConfig) {
  const { status, body } = await gatewayCall(`${LIVE_URL}/orders?count=1`, { method: "GET", headers: { Authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}` } });
  if (status !== 200) throw new Error(`Razorpay refused the keys: ${body?.error?.description ?? status}`);
}

export function verifyRazorpaySignature(
  keySecret: string,
  orderId: string,
  paymentId: string,
  signature: string
): boolean {
  const expected = createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest();
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
