/**
 * SSLCommerz (Bangladesh): bKash, Nagad, Rocket, Upay, cards and internet banking behind one
 * checkout page. keyId = Store ID, keySecret = Store Password.
 *
 * SSLCommerz runs two test servers. Stores made from the newer merchant panel live on
 * sandbox-gw.sslcommerz.com and older ones on sandbox.sslcommerz.com; each server says "no such
 * store" for the other's stores. In test mode the newer one is asked first, the older one if it
 * does not know the store, and whichever knows it is remembered for that store.
 */
import { gatewayCall } from "./http";

const LIVE = "https://securepay.sslcommerz.com";
const SANDBOXES = ["https://sandbox-gw.sslcommerz.com", "https://sandbox.sslcommerz.com"];

export interface SslCommerzConfig { keyId: string; keySecret: string; sandbox: boolean }

/** The test server that knows each store, once found. */
const knownHost = new Map<string, string>();
const hostsFor = (c: SslCommerzConfig) => {
  if (!c.sandbox) return [LIVE];
  const k = knownHost.get(c.keyId);
  return k ? [k, ...SANDBOXES.filter((h) => h !== k)] : SANDBOXES;
};
/** "This server has no such store", as opposed to "wrong password" or anything else. */
const unknownStore = (reason: string) => /invalid store id|store credential error|store is de-?active|store is inactive/i.test(reason);

const serverDown = (body: unknown) =>
  typeof body === "string" && /SQLSTATE|Fatal error|<html|Too many connections|Service Unavailable|Bad Gateway/i.test(body);
const downError = () => Object.assign(new Error("SSLCommerz's server is busy or down (their side). Try again later."), { code: "GW_DOWN" });

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

export async function createSslCommerzPayment(
  cfg: SslCommerzConfig,
  p: { tranId: string; amount: number; currency: string; customerName: string; customerEmail: string; customerPhone: string; customerAddress: string; description: string; successUrl: string; failUrl: string; cancelUrl: string },
): Promise<{ url: string }> {
  const data = form({
    store_id: cfg.keyId, store_passwd: cfg.keySecret, tran_id: p.tranId,
    total_amount: p.amount.toFixed(2), currency: p.currency,
    success_url: p.successUrl, fail_url: p.failUrl, cancel_url: p.cancelUrl,
    cus_name: p.customerName || "Customer",
    // SSLCommerz refuses a payment without an email or phone; a customer may have signed up without one
    cus_email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.customerEmail) ? p.customerEmail : "customer@example.com",
    cus_phone: p.customerPhone || "01700000000",
    cus_add1: p.customerAddress || "N/A", cus_city: "N/A", cus_country: "Bangladesh",
    shipping_method: "NO", num_of_item: "1",
    product_name: p.description.slice(0, 250) || "Order", product_category: "Order", product_profile: "general",
  });
  let last = "no answer";
  for (const host of hostsFor(cfg)) {
    const { body } = await gatewayCall(`${host}/gwprocess/v4/api.php`, { form: data });
    if (serverDown(body)) throw downError();
    if (body?.status === "SUCCESS" && body?.GatewayPageURL) {
      if (cfg.sandbox) knownHost.set(cfg.keyId, host);
      return { url: String(body.GatewayPageURL) };
    }
    last = String(body?.failedreason || (typeof body === "string" ? body.slice(0, 160) : "no answer"));
    // only "no such store here" sends us to the other test server; a wrong password is final
    if (!unknownStore(last)) break;
  }
  throw new Error(`SSLCommerz did not start the payment: ${last}`);
}

/**
 * Where a payment stands, asked by our own transaction id. The two test servers answer this in
 * two shapes: the older one a list of attempts under `element`, the newer one a single record.
 */
export async function checkSslCommerzPayment(cfg: SslCommerzConfig, tranId: string): Promise<{ state: "paid" | "pending" | "failed"; amount: number; ref: string }> {
  const q = new URLSearchParams({ tran_id: tranId, store_id: cfg.keyId, store_passwd: cfg.keySecret, format: "json" });
  let lastErr = "";
  for (const host of hostsFor(cfg)) {
    const { body } = await gatewayCall(`${host}/validator/api/merchantTransIDvalidationAPI.php?${q}`, { method: "GET" });
    if (serverDown(body)) throw downError();
    if (!body || typeof body !== "object") { lastErr = typeof body === "string" ? body.slice(0, 160) : "no answer"; continue; }
    const rows: Record<string, unknown>[] = Array.isArray(body.element) ? body.element : body.status ? [body] : [];
    // a paid attempt wins over earlier failed ones for the same id
    const paid = rows.find((r) => /^(VALID|VALIDATED)$/i.test(String(r.status)));
    if (paid) {
      // currency_amount is in the currency we asked for; amount is after SSLCommerz's own conversion
      return { state: "paid", amount: Number(paid.currency_amount || paid.amount || 0), ref: String(paid.bank_tran_id || paid.val_id || tranId) };
    }
    if (rows.some((r) => /^(FAILED|CANCELLED|EXPIRED)$/i.test(String(r.status)))) return { state: "failed", amount: 0, ref: tranId };
    // nothing recorded yet on this server: the payment may simply not be finished
    // (after a restart we may not know which test server has the store yet, so ask the other too)
    if (cfg.sandbox && !knownHost.has(cfg.keyId)) continue;
    return { state: "pending", amount: 0, ref: tranId };
  }
  if (lastErr) throw new Error(`SSLCommerz could not be asked: ${lastErr}`);
  return { state: "pending", amount: 0, ref: tranId };
}

/**
 * Admin's "Test connection". SSLCommerz has no "who am I" call, so this opens a ৳10 checkout and
 * never visits it: no money moves, and a wrong Store ID or password is refused at this step.
 */
export async function testSslCommerz(cfg: SslCommerzConfig) {
  await createSslCommerzPayment(cfg, {
    tranId: `TEST-${Date.now()}`, amount: 10, currency: "BDT", customerName: "Connection test", customerEmail: "", customerPhone: "", customerAddress: "",
    description: "Connection test (not a payment)", successUrl: "https://example.com", failUrl: "https://example.com", cancelUrl: "https://example.com",
  });
}
