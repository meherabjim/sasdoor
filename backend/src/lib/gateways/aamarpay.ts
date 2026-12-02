/**
 * aamarPay (Bangladesh): bKash, Nagad, Rocket, cards and banks behind one checkout page.
 * keyId = Store ID, keySecret = Signature key. Public test store: aamarpaytest.
 */
import { gatewayCall } from "./http";

const LIVE = "https://secure.aamarpay.com";
const SANDBOX = "https://sandbox.aamarpay.com";

export interface AamarPayConfig { keyId: string; keySecret: string; sandbox: boolean }

const baseOf = (c: AamarPayConfig) => (c.sandbox ? SANDBOX : LIVE);

/**
 * aamarPay answered with an error page instead of JSON (its sandbox has been seen replying
 * "Too many connections" from its own database). That is their server, not our keys.
 */
const serverDown = (body: unknown) =>
  typeof body === "string" && /SQLSTATE|Fatal error|<html|<br|Too many connections|Service Unavailable/i.test(body);
const downError = (_body: unknown) =>
  Object.assign(new Error("aamarPay's server is busy or down (their side). Try again later."), { code: "GW_DOWN" });

/** aamarPay answers some failures as a bare string (even a database error page), others as an object of field errors. */
const reason = (body: unknown) =>
  typeof body === "string" ? body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)
  : body && typeof body === "object" ? Object.values(body as Record<string, unknown>).flat().join(" ").slice(0, 160) : "no answer";

export async function createAamarPayPayment(
  cfg: AamarPayConfig,
  p: { tranId: string; amount: number; currency: string; customerName: string; customerEmail: string; customerPhone: string; customerAddress: string; description: string; successUrl: string; failUrl: string; cancelUrl: string },
): Promise<{ url: string }> {
  const { body } = await gatewayCall(`${baseOf(cfg)}/jsonpost.php`, {
    json: {
      store_id: cfg.keyId, signature_key: cfg.keySecret, tran_id: p.tranId,
      amount: p.amount.toFixed(2), currency: p.currency, desc: p.description,
      success_url: p.successUrl, fail_url: p.failUrl, cancel_url: p.cancelUrl,
      cus_name: p.customerName || "Customer",
      // aamarPay refuses a payment without an email; a customer who signed up by phone has none
      cus_email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.customerEmail) ? p.customerEmail : "customer@example.com",
      cus_phone: p.customerPhone || "01700000000", cus_add1: p.customerAddress || "Dhaka", cus_city: "Dhaka", cus_country: "Bangladesh",
      type: "json",
    },
  });
  if (serverDown(body)) throw downError(body);
  if (body?.result !== "true" && body?.result !== true || !body?.payment_url) throw new Error(`aamarPay did not start the payment: ${reason(body)}`);
  return { url: body.payment_url as string };
}

/** Where a payment stands, asked by our own transaction id. "Successful" is paid. */
export async function checkAamarPayPayment(cfg: AamarPayConfig, tranId: string): Promise<{ state: "paid" | "pending" | "failed"; amount: number; ref: string }> {
  const q = new URLSearchParams({ request_id: tranId, store_id: cfg.keyId, signature_key: cfg.keySecret, type: "json" });
  const { body } = await gatewayCall(`${baseOf(cfg)}/api/v1/trxcheck/request.php?${q}`, { method: "GET" });
  if (serverDown(body)) throw downError(body);
  if (!body || typeof body !== "object") throw new Error(`aamarPay could not be asked: ${reason(body)}`);
  const status = String(body.pay_status ?? "");
  const state = status === "Successful" ? "paid" : /fail|cancel|reject/i.test(status) ? "failed" : "pending";
  return { state, amount: Number(body.amount ?? body.amount_original ?? 0), ref: String(body.pg_txnid || body.mer_txnid || tranId) };
}

/**
 * Admin's "Test connection". aamarPay has no "who am I" call, so this opens a ৳10 checkout and
 * never visits it: no money moves, and wrong keys are refused at this step.
 */
export async function testAamarPay(cfg: AamarPayConfig) {
  await createAamarPayPayment(cfg, {
    tranId: `SAS-TEST-${Date.now()}`, amount: 10, currency: "BDT", customerName: "Connection test", customerEmail: "", customerPhone: "", customerAddress: "",
    description: "Connection test (not a payment)", successUrl: "https://example.com", failUrl: "https://example.com", cancelUrl: "https://example.com",
  });
}
