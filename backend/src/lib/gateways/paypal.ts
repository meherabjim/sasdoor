/** PayPal Orders API v2. The customer logs in and pays on PayPal's own page. */
import { gatewayCall } from "./http";

const LIVE = "https://api-m.paypal.com";
const SANDBOX = "https://api-m.sandbox.paypal.com";

export interface PayPalConfig { keyId: string; keySecret: string; sandbox: boolean }

const baseOf = (c: PayPalConfig) => (c.sandbox ? SANDBOX : LIVE);

async function accessToken(cfg: PayPalConfig): Promise<string> {
  const { body } = await gatewayCall(`${baseOf(cfg)}/v1/oauth2/token`, {
    headers: { Authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}` },
    form: "grant_type=client_credentials",
  });
  if (!body?.access_token) throw new Error(`PayPal rejected the keys (${body?.error_description ?? "no token"}). Check them and test mode.`);
  return body.access_token as string;
}

/** Admin's "Test connection": can we log in with these keys? */
export const testPayPal = async (cfg: PayPalConfig) => { await accessToken(cfg); };

export async function createPayPalOrder(
  cfg: PayPalConfig,
  p: { amount: number; currency: string; returnUrl: string; cancelUrl: string; description: string; brand?: string },
): Promise<{ orderId: string; approveUrl: string }> {
  const token = await accessToken(cfg);
  const { body } = await gatewayCall(`${baseOf(cfg)}/v2/checkout/orders`, {
    headers: { Authorization: `Bearer ${token}` },
    json: {
      intent: "CAPTURE",
      purchase_units: [{ amount: { currency_code: p.currency, value: p.amount.toFixed(2) }, description: p.description }],
      application_context: { return_url: p.returnUrl, cancel_url: p.cancelUrl, brand_name: (p.brand || "Shop").slice(0, 127), user_action: "PAY_NOW" },
    },
  });
  const approveUrl = (body?.links as { rel: string; href: string }[] | undefined)?.find((l) => l.rel === "approve")?.href;
  if (!body?.id || !approveUrl) throw new Error(`PayPal did not start the payment: ${body?.message ?? JSON.stringify(body).slice(0, 200)}`);
  return { orderId: body.id as string, approveUrl };
}

export async function capturePayPalOrder(cfg: PayPalConfig, orderId: string): Promise<{ paid: boolean; transactionId: string; amount: number; currency: string }> {
  const token = await accessToken(cfg);
  const { body } = await gatewayCall(`${baseOf(cfg)}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, json: {} });
  const cap = body?.purchase_units?.[0]?.payments?.captures?.[0];
  return { paid: body?.status === "COMPLETED", transactionId: String(cap?.id ?? orderId), amount: Number(cap?.amount?.value ?? 0), currency: String(cap?.amount?.currency_code ?? "") };
}
