/**
 * ShurjoPay (Bangladesh): bKash, Nagad, cards and banks behind one checkout page.
 * The customer's bKash number and code are typed on ShurjoPay's own page; we never see them.
 */
import { gatewayCall } from "./http";

const LIVE = "https://engine.shurjopayment.com";
const SANDBOX = "https://sandbox.shurjopayment.com";

export interface ShurjoPayConfig { keyId: string; keySecret: string; sandbox: boolean }

const baseOf = (c: ShurjoPayConfig) => (c.sandbox ? SANDBOX : LIVE);

type Token = { token: string; store_id: number; execute_url: string; expires_in?: number };

async function freshToken(cfg: ShurjoPayConfig) {
  const { body } = await gatewayCall(`${baseOf(cfg)}/api/get_token`, { json: { username: cfg.keyId, password: cfg.keySecret } });
  if (!body?.token) throw new Error(`ShurjoPay rejected the keys (${body?.message ?? "no token"}). Check them and test mode.`);
  return body as Token;
}

/**
 * The login is kept for a few minutes. Asking for a new one took about a second, and the payment
 * box checks a payment every few seconds. Kept per set of keys, so changed keys log in again.
 */
const KEEP_MS = 5 * 60_000;
const tokens = new Map<string, { t: Token; until: number }>();
const keyOf = (c: ShurjoPayConfig) => `${c.sandbox}:${c.keyId}:${c.keySecret}`;
async function getToken(cfg: ShurjoPayConfig, fresh = false) {
  const k = keyOf(cfg);
  const kept = tokens.get(k);
  if (!fresh && kept && kept.until > Date.now()) return kept.t;
  const t = await freshToken(cfg);
  const life = Number(t.expires_in) > 0 ? Number(t.expires_in) * 1000 - 60_000 : KEEP_MS;
  tokens.set(k, { t, until: Date.now() + Math.min(KEEP_MS, Math.max(0, life)) });
  return t;
}

/** Admin's "Test connection": always a real login with these keys, never a kept one. */
export const testShurjoPay = async (cfg: ShurjoPayConfig) => { await freshToken(cfg); };

export async function createShurjoPayOrder(
  cfg: ShurjoPayConfig,
  p: { orderId: string; amount: number; currency: string; customerName: string; customerEmail: string; customerPhone: string; customerAddress: string; returnUrl: string; cancelUrl: string },
): Promise<{ checkoutUrl: string; spOrderId: string }> {
  const send = (t: Token) => gatewayCall(t.execute_url || `${baseOf(cfg)}/api/secret-pay`, {
    headers: { Authorization: `Bearer ${t.token}` },
    json: {
      prefix: "SAS", token: t.token, store_id: t.store_id, order_id: p.orderId, amount: p.amount, currency: p.currency,
      return_url: p.returnUrl, cancel_url: p.cancelUrl,
      customer_name: p.customerName, customer_email: p.customerEmail, customer_phone: p.customerPhone,
      customer_address: p.customerAddress || "Bangladesh", customer_city: "Dhaka", customer_post_code: "1200", client_ip: "127.0.0.1",
    },
  });
  let { body } = await send(await getToken(cfg));
  // refused with a kept login: log in again and ask once more
  if (!body?.checkout_url) ({ body } = await send(await getToken(cfg, true)));
  if (!body?.checkout_url) throw new Error(`ShurjoPay did not start the payment: ${body?.message ?? body?.massage ?? JSON.stringify(body).slice(0, 200)}`);
  return { checkoutUrl: body.checkout_url as string, spOrderId: body.sp_order_id as string };
}

/**
 * Ask ShurjoPay what happened to this payment.
 * sp_code 1000 is "Success"; 1068 is "initiated", meaning the customer has not finished yet.
 */
export async function verifyShurjoPayOrder(cfg: ShurjoPayConfig, spOrderId: string): Promise<{ state: "paid" | "pending" | "failed"; paid: boolean; transactionId: string; amount: number }> {
  const ask = async (t: Token) => {
    const { status, body } = await gatewayCall(`${baseOf(cfg)}/api/verification`, { headers: { Authorization: `Bearer ${t.token}` }, json: { order_id: spOrderId } });
    return { status, row: Array.isArray(body) ? body[0] : body };
  };
  let { status, row } = await ask(await getToken(cfg));
  // anything but a clear answer about this payment may be a login that ran out: never read it as "not paid"
  if (status === 401 || status === 403 || !row?.sp_code || (!row?.bank_status && String(row.sp_code) !== "1068")) ({ status, row } = await ask(await getToken(cfg, true)));
  const code = String(row?.sp_code ?? "");
  const state = code === "1000" && row?.bank_status === "Success" ? "paid" : code === "1068" || !row?.bank_status ? "pending" : "failed";
  return { state, paid: state === "paid", transactionId: String(row?.bank_trx_id || row?.invoice_no || spOrderId), amount: Number(row?.payable_amount ?? row?.amount ?? 0) };
}
