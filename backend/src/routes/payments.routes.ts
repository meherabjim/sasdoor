import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { bad, HttpError, ok, parse } from "../lib/http";
import { n, r2 } from "../lib/money";
import { env } from "../config/env";
import { requireAuth } from "../middleware/auth";
import { createShurjoPayOrder, testShurjoPay, verifyShurjoPayOrder } from "../lib/gateways/shurjopay";
import { capturePayPalOrder, createPayPalOrder, testPayPal } from "../lib/gateways/paypal";
import { createRazorpayOrder, testRazorpay, verifyRazorpaySignature } from "../lib/gateways/razorpay";
import { createStripeSession, getStripeSession, testStripe } from "../lib/gateways/stripe";
import { isNetworkError } from "../lib/gateways/http";
import { checkAamarPayPayment, createAamarPayPayment, testAamarPay } from "../lib/gateways/aamarpay";
import { checkSslCommerzPayment, createSslCommerzPayment, testSslCommerz } from "../lib/gateways/sslcommerz";
import { getSettings } from "./settings.routes";
import { confirmPaidQuote, reachShopIfPaid } from "../lib/confirmOrder";
import { amountAllowed, payRange } from "../lib/payRule";
import { customerAccounts, methodFor } from "../lib/payAccounts";

/** Money can be taken from an order the customer has placed, until it is cancelled. A price still waiting for their yes (QUOTED) is not an order yet. */
const PAYABLE = ["NEW", "CONFIRMED", "IN_PRODUCTION", "READY", "DELIVERED"];
/** Rows that count as money: cash the shop typed in (no gateway status) and settled online payments. */
export const REAL_PAYMENT = { OR: [{ gatewayStatus: null }, { gatewayStatus: "PAID" }] };

/** What the gateway charges for an amount in taka. */
const charge = (taka: number, bdtPerUnit: unknown) => r2(taka / (n(bdtPerUnit as never) || 1));

/**
 * Turn a PENDING online payment into a PAID one, once.
 *
 * Claiming the row with updateMany is what makes this safe to call twice: the gateway's
 * return page can be reloaded, and Razorpay's handler can be replayed, but only the call
 * that flips PENDING to PAID goes on to add the money to the order.
 */
export async function settle(epId: number, ref: string, from: "PENDING" | "REVIEW" | "CLAIM" | "FAILED" = "PENDING") {
  let accepted = 0;
  // 1. The money, on its own and committed first: whatever happens next, a payment is never lost.
  const ep = await prisma.$transaction(async (tx) => {
    const row0 = await tx.estimatePayment.findUnique({ where: { id: epId } });
    if (!row0 || row0.gatewayStatus !== from) return null;
    const est0 = await tx.estimate.findUniqueOrThrow({ where: { id: row0.estimateId } });
    // Money that cannot simply be added: the order was cancelled meanwhile, or this would take it
    // past its price (two payments for the same balance). It is kept, for the shop to look at.
    if (est0.status === "CANCELLED" || n(est0.paidAmount) + n(row0.amount) > n(est0.grandTotal) + 0.01) {
      await tx.estimatePayment.updateMany({ where: { id: epId, gatewayStatus: from }, data: { gatewayStatus: "REVIEW", gatewayRef: ref } });
      console.error(`[payment] #${epId} needs the shop: ${est0.status === "CANCELLED" ? "the order is cancelled" : "it would pay more than the price"}`);
      return null;
    }
    const claimed = await tx.estimatePayment.updateMany({ where: { id: epId, gatewayStatus: from }, data: { gatewayStatus: "PAID", gatewayRef: ref, paidAt: new Date() } });
    if (claimed.count === 0) return null;
    const row = await tx.estimatePayment.findUniqueOrThrow({ where: { id: epId } });
    // a price the customer said yes to and is paying for, even if its wait ran out meanwhile
    const lapsedQuote = est0.status === "QUOTED" && !est0.payFirst && row.gatewayName !== null;
    const est = await tx.estimate.update({ where: { id: row.estimateId }, data: { paidAmount: { increment: row.amount }, ...(lapsedQuote ? { payFirst: true } : {}) } });
    // Only what the shop's rule asks for (the full price, a deposit, or any payment) makes it
    // the shop's order. Until then it stays "Awaiting payment", hidden from the shop.
    accepted = await reachShopIfPaid(tx, est);
    return row;
  });
  // 2. A price the customer said yes to, now paid enough, becomes the order.
  await confirmPaidQuote(accepted);
  return ep;
}

/** Has the keys it needs. Stripe Checkout only uses the secret key; the others need both. */
const hasKeys = (g: { id: string; keyId: string | null; keySecret: string | null }) => !!g.keySecret && (g.id === "stripe" || !!g.keyId);
const cfgOf = (g: { keyId: string | null; keySecret: string | null; sandbox: boolean }) => ({ keyId: g.keyId ?? "", keySecret: g.keySecret ?? "", sandbox: g.sandbox });

/** Log in to the gateway with these keys, taking no money. Throws the gateway's own reason if it refuses. */
async function testKeys(g: { id: string; keyId: string | null; keySecret: string | null; sandbox: boolean }) {
  const cfg = cfgOf(g);
  if (g.id === "shurjopay") await testShurjoPay(cfg);
  else if (g.id === "paypal") await testPayPal(cfg);
  else if (g.id === "stripe") await testStripe(cfg);
  else if (g.id === "aamarpay") await testAamarPay(cfg);
  else if (g.id === "sslcommerz") await testSslCommerz(cfg);
  else await testRazorpay(cfg);
}

/**
 * Gateways whose server is not answering. While a gateway is in here customers are not offered
 * it: a payment method that can only fail is worse than one fewer choice. Every few minutes it
 * is asked again in the background, and it comes back only once it actually answers, so no
 * customer is the one to find out it is still down.
 */
// Whether it is down lives in the database (downSince), so restarting the API does not forget it.
// Only when to look again is kept in memory: after a restart a down gateway is simply checked at once.
const RECHECK = 3 * 60_000;
const recheckAt = new Map<string, number>();
const checking = new Set<string>();
async function markDown(id: string) {
  recheckAt.set(id, Date.now() + RECHECK);
  await prisma.paymentGateway.updateMany({ where: { id, downSince: null }, data: { downSince: new Date() } }).catch(() => {});
}
async function markUp(id: string) {
  recheckAt.delete(id);
  await prisma.paymentGateway.updateMany({ where: { id, NOT: { downSince: null } }, data: { downSince: null } }).catch(() => {});
}
const isDown = (g: { downSince: Date | null }) => !!g.downSince;
function recheckDown(gateways: { id: string; keyId: string | null; keySecret: string | null; sandbox: boolean; downSince: Date | null }[]) {
  for (const g of gateways) {
    if (!g.downSince || checking.has(g.id) || Date.now() < (recheckAt.get(g.id) ?? 0)) continue;
    checking.add(g.id);
    testKeys(g).then(() => markUp(g.id), () => markDown(g.id)).finally(() => checking.delete(g.id));
  }
}

// ---------------- Admin: /api/admin/payment-gateways ----------------
const admin = Router();

/**
 * A gateway as the admin page sees it: the secret never leaves the server, only its last four
 * characters so the shop can tell which key is saved. Leaving the box empty keeps it.
 */
const forAdmin = (g: { keySecret: string | null; downSince: Date | null } & Record<string, unknown>) => {
  const { keySecret, ...rest } = g;
  return { ...rest, keySecret: null, secretHint: keySecret ? `…${keySecret.slice(-4)}` : null, down: !!g.downSince };
};

admin.get("/", async (_req, res) => {
  const list = await prisma.paymentGateway.findMany({ orderBy: { sortOrder: "asc" } });
  recheckDown(list);
  res.json(ok(list.map(forAdmin)));
});

admin.put("/:id", async (req, res) => {
  const id = String(req.params.id);
  const b = parse(z.object({
    displayName: z.string().trim().min(1).max(40),
    enabled: z.boolean(),
    sandbox: z.boolean(),
    keyId: z.string().trim().nullish(),
    keySecret: z.string().trim().nullish(),
    currency: z.string().trim().toUpperCase().length(3),
    bdtPerUnit: z.coerce.number().positive().max(100000),
    countries: z.array(z.string().length(2).toUpperCase()),
    sortOrder: z.coerce.number().int().min(0).max(99),
  }).partial(), req.body);
  const old = await prisma.paymentGateway.findUnique({ where: { id } });
  if (!old) throw new HttpError(404, "No such gateway");
  const next = { ...old, ...b };
  if (next.enabled && !hasKeys(next)) throw bad(id === "stripe" ? "Add the Stripe secret key before turning it on" : "Add the gateway's keys before turning it on");
  // ShurjoPay's public test login only exists on its test server; on the live one it is "Invalid credentials"
  if (id === "shurjopay" && next.keyId === "sp_sandbox" && !next.sandbox) throw bad("sp_sandbox is ShurjoPay's test login, so keep Test mode ticked. For real payments, enter the merchant username and password ShurjoPay gave you, then untick Test mode.");
  // PayPal and Razorpay say in the key itself which server it is for
  if (id === "aamarpay" && next.keyId === "aamarpaytest" && !next.sandbox) throw bad("aamarpaytest is aamarPay's public test store, so keep Test mode ticked. For real payments, enter the Store ID and Signature key aamarPay gave you, then untick Test mode.");
  if (id === "razorpay" && next.keyId?.startsWith("rzp_test_") && !next.sandbox) throw bad("That is a Razorpay test key (rzp_test_…), so keep Test mode ticked.");
  if (id === "stripe" && next.keySecret && !/^(sk|rk)_(test|live)_/.test(next.keySecret)) throw bad("The Stripe secret key starts with sk_test_ or sk_live_ (Developers → API keys in Stripe).");
  if (id === "stripe" && next.keySecret?.includes("_test_") && !next.sandbox) throw bad("That is a Stripe test key (sk_test_…), so keep Test mode ticked. For real payments use the sk_live_ key.");
  if (id === "stripe" && next.keySecret?.includes("_live_") && next.sandbox) throw bad("That is a live Stripe key (sk_live_…), which takes real money: untick Test mode, or use the sk_test_ key to test.");
  // Turning a gateway on, or changing the keys of one that is on, is checked with the gateway
  // first: customers must never be offered a payment method that cannot take their money.
  const keysChanged = next.keyId !== old.keyId || next.keySecret !== old.keySecret || next.sandbox !== old.sandbox;
  // Keys the gateway refuses keep it off. A gateway that could not be reached at all (its server
  // down, the internet out) has not refused anything, so the shop may still turn it on, warned.
  let warning = "";
  if (next.enabled && (!old.enabled || keysChanged)) {
    try { await testKeys(next); await markUp(id); }
    catch (err) {
      if (!isNetworkError(err)) throw bad(`Not turned on. ${err instanceof Error ? err.message : "the gateway refused the keys"}`);
      await markDown(id);
      warning = (err as NodeJS.ErrnoException).code === "GW_DOWN" ? (err as Error).message : `Could not reach ${next.displayName} to check the keys just now.`;
    }
  }
  const saved = await prisma.paymentGateway.update({ where: { id }, data: b });
  res.json(ok(forAdmin(saved), warning
    ? `${next.displayName} is on, but its server is not answering. Customers won't see it until it answers (checked every few minutes).`
    : next.enabled && !old.enabled ? `${next.displayName} checked the keys and is now on` : "Saved"));
});

/** Try the saved keys against the gateway, without taking any money. */
admin.post("/:id/test", async (req, res) => {
  const gw = await prisma.paymentGateway.findUnique({ where: { id: String(req.params.id) } });
  if (!gw) throw new HttpError(404, "No such gateway");
  if (!hasKeys(gw)) throw bad("Save the keys first");
  try { await testKeys(gw); await markUp(gw.id); } catch (err) {
    if (isNetworkError(err)) await markDown(gw.id);
    throw bad(isNetworkError(err) ? `Could not reach ${gw.displayName} just now (the internet connection or their server). Try again in a minute.` : err instanceof Error ? err.message : "The gateway refused the keys");
  }
  res.json(ok(null, `${gw.displayName} accepted the keys (${gw.sandbox ? "test mode" : "live, real money"})`));
});

/**
 * The shop has checked a payment whose amount did not match (it is in their gateway dashboard)
 * and accepts it: now it counts. Turning it down is the delete button, which never touched the total.
 */
admin.post("/payments/:pid/accept", async (req, res) => {
  const ep = await prisma.estimatePayment.findUnique({ where: { id: parseInt(String(req.params.pid), 10) || -1 } });
  if (!ep || ep.gatewayStatus !== "REVIEW") throw bad("Only a payment waiting for a check can be accepted");
  await settle(ep.id, ep.gatewayRef ?? "", "REVIEW");
  res.json(ok(null, "Payment accepted and added to the order"));
});

export default admin;

// ---------------- Public: /api/public/payment ----------------
export const publicPaymentRouter = Router();

/** Gateways the customer may use from this country. A gateway with no countries is for everyone. */
publicPaymentRouter.get("/gateways", async (req, res) => {
  const country = String(req.query.country ?? "").toUpperCase();
  const all = await prisma.paymentGateway.findMany({ where: { enabled: true }, orderBy: { sortOrder: "asc" } });
  recheckDown(all);
  res.json(ok(all
    .filter((g) => (g.countries.length === 0 || g.countries.includes(country)) && !isDown(g))
    .map((g) => ({ id: g.id, displayName: g.displayName, currency: g.currency, bdtPerUnit: g.bdtPerUnit, worldwide: g.countries.length === 0 }))));
});

const zInitiate = z.object({
  estimateId: z.coerce.number().int().positive(),
  gateway: z.enum(["shurjopay", "aamarpay", "sslcommerz", "paypal", "razorpay", "stripe"]),
  amount: z.coerce.number().positive().optional(),
  country: z.string().trim().toUpperCase().max(5).default(""),
  /** Open the gateway in a small window over the site instead of sending the customer away. */
  popup: z.boolean().default(false),
});

/**
 * What may be paid now on an order. For a customer, and for the admin while Admin permission is
 * off, the shop's rule (Full, Half, Any). For the admin with Admin permission on, any amount:
 * they take what the customer hands over.
 */
function rangeFor(est: Parameters<typeof payRange>[0], settings: Awaited<ReturnType<typeof getSettings>>, byAdmin: boolean) {
  const r = payRange(est, settings);
  if (!byAdmin || !settings.manualPayments) return r;
  return { ...r, rule: "ANY" as const, fixed: null, min: Math.min(r.due, 1) };
}

/** Is this order one that can take a payment now? */
function assertPayable(est: { status: string; payFirst: boolean; needsQuote: boolean }) {
  // a price the customer has said yes to (QUOTED, waiting for its payment) is paid for like an order
  const acceptedQuote = est.status === "QUOTED" && est.payFirst;
  if (!PAYABLE.includes(est.status) && !acceptedQuote) throw bad("This order cannot take a payment now");
  // a carving nobody has priced is a guess until the shop approves it: no money before that
  if (est.needsQuote && est.status === "NEW") throw bad("The shop has to approve the price of your own carving before you can pay");
}

/**
 * Start one online payment on an order and say where to send the payer. The customer's own
 * Pay Now and the admin's "Online payment" on an order both come here, so both follow the same
 * gateways, amounts and rule.
 */
async function startOnline(
  est: { id: number; estimateNo: string; status: string; payFirst: boolean; needsQuote: boolean; grandTotal: unknown; paidAmount: unknown },
  payer: { name: string; email: string; phone: string; address: string },
  b: z.infer<typeof zInitiate>,
  byAdmin: boolean,
) {
  assertPayable(est);
  const settings = await getSettings();
  const range = rangeFor(est, settings, byAdmin);
  if (range.due <= 0) throw bad("This order is fully paid");
  // What the rule allows: never less than it asks for, never more than is due. No amount sent means the whole balance.
  const asked = b.amount === undefined ? range.due : r2(Math.min(b.amount, range.due));
  if (!amountAllowed(range, asked)) throw bad(range.fixed && range.fixed.length > 1 ? `Please pay ${range.fixed[0]} (the advance) or ${range.fixed[1]} (the full amount)` : range.fixed ? `Please pay ${range.fixed[0]}` : `Please pay at least ${range.min} now`);
  const taka = asked;

  const gw = await prisma.paymentGateway.findUnique({ where: { id: b.gateway } });
  if (!gw || !gw.enabled || !hasKeys(gw)) throw new HttpError(404, "This payment method is not available");
  // the same rule the list uses, so a country cannot be skipped by calling this directly
  if (gw.countries.length > 0 && !gw.countries.includes(b.country)) throw bad("This payment method is not offered in your country");
  // from the shop's own screen only the ones that come back in a popup (PayPal and Razorpay finish on the customer's pages)
  if (byAdmin && !["shurjopay", "aamarpay", "sslcommerz", "stripe"].includes(gw.id)) throw bad(`${gw.displayName} cannot be taken from here. Use ShurjoPay, aamarPay, SSLCommerz or Stripe.`);

  // what the payer sees on the gateway page next to the order number
  const shopName = settings.companyName;
  const gwCharge = charge(taka, gw.bdtPerUnit);
  const ep = await prisma.estimatePayment.create({
    data: {
      estimateId: est.id, amount: taka, method: "OTHER", gatewayName: gw.id, gatewayStatus: "PENDING",
      note: `Online via ${gw.displayName}: ${gwCharge} ${gw.currency}${byAdmin ? " (taken by the shop)" : ""}`,
    },
  });
  const cfg = cfgOf(gw);
  // ShurjoPay, aamarPay, SSLCommerz and Stripe go in a popup the box can follow; PayPal keeps its own full page
  const popup = (b.popup || byAdmin) && ["shurjopay", "aamarpay", "sslcommerz", "stripe"].includes(gw.id);
  const back = `${env.publicUrl}/api/public/payment/callback/${gw.id}?ep=${ep.id}${popup ? "&popup=1" : ""}`;
  try {
    if (gw.id === "shurjopay") {
      const o = await createShurjoPayOrder(cfg, {
        orderId: `SAS-${ep.id}`, amount: gwCharge, currency: gw.currency,
        customerName: payer.name, customerEmail: payer.email, customerPhone: payer.phone, customerAddress: payer.address,
        returnUrl: back, cancelUrl: `${back}&cancelled=1`,
      });
      await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: o.spOrderId } });
      return { type: popup ? "popup" : "redirect", url: o.checkoutUrl, epId: ep.id };
    }
    if (gw.id === "aamarpay") {
      // our own id, unique per attempt: aamarPay is asked about the payment by this
      const tranId = `SAS-${ep.id}-${Date.now()}`;
      const o = await createAamarPayPayment(cfg, {
        tranId, amount: gwCharge, currency: gw.currency, description: `${shopName} ${est.estimateNo}`,
        customerName: payer.name, customerEmail: payer.email, customerPhone: payer.phone, customerAddress: payer.address,
        successUrl: back, failUrl: back, cancelUrl: `${back}&cancelled=1`,
      });
      await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: tranId } });
      return { type: popup ? "popup" : "redirect", url: o.url, epId: ep.id };
    }
    if (gw.id === "sslcommerz") {
      // our own id, unique per attempt: SSLCommerz is asked about the payment by this
      const tranId = `SAS-${ep.id}-${Date.now()}`;
      const o = await createSslCommerzPayment(cfg, {
        tranId, amount: gwCharge, currency: gw.currency, description: `${shopName} ${est.estimateNo}`,
        customerName: payer.name, customerEmail: payer.email, customerPhone: payer.phone, customerAddress: payer.address,
        successUrl: back, failUrl: back, cancelUrl: `${back}&cancelled=1`,
      });
      await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: tranId } });
      return { type: popup ? "popup" : "redirect", url: o.url, epId: ep.id };
    }
    if (gw.id === "stripe") {
      const o = await createStripeSession(cfg, { amount: gwCharge, currency: gw.currency, successUrl: back, cancelUrl: `${back}&cancelled=1`, description: `${shopName} ${est.estimateNo}`, email: payer.email || undefined });
      await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: o.id } });
      return { type: popup ? "popup" : "redirect", url: o.url, epId: ep.id };
    }
    if (gw.id === "paypal") {
      const o = await createPayPalOrder(cfg, { brand: shopName, amount: gwCharge, currency: gw.currency, returnUrl: back, cancelUrl: `${back}&cancelled=1`, description: `${shopName} ${est.estimateNo}` });
      await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: o.orderId } });
      return { type: "redirect", url: o.approveUrl };
    }
    const o = await createRazorpayOrder(cfg, { amount: gwCharge, currency: gw.currency, receiptId: `SAS-${ep.id}`, description: `${shopName} ${est.estimateNo}` });
    await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayRef: o.orderId } });
    return { type: "razorpay", orderId: o.orderId, amount: o.amount, currency: o.currency, keyId: o.keyId, epId: ep.id };
  } catch (err) {
    await prisma.estimatePayment.update({ where: { id: ep.id }, data: { gatewayStatus: "FAILED" } });
    console.error(`[payment] ${gw.id} could not start:`, err);
    // its server is down: stop offering it for a while, and tell this payer to pick another
    if (isNetworkError(err)) {
      await markDown(gw.id);
      throw bad(`${gw.displayName} is not answering right now. Please choose another way to pay, or try again in a few minutes.`);
    }
    throw bad(`The payment could not be started. ${err instanceof Error ? err.message : ""}`.trim());
  }
}

publicPaymentRouter.post("/initiate", requireAuth, async (req, res) => {
  const b = parse(zInitiate, req.body);
  const customer = await prisma.customer.findUnique({ where: { userId: req.user!.id }, include: { user: true } });
  const est = customer ? await prisma.estimate.findFirst({ where: { id: b.estimateId, customerId: customer.id } }) : null;
  if (!customer || !est) throw new HttpError(404, "Order not found");
  res.json(ok(await startOnline(est, { name: customer.name, email: customer.user?.email ?? "", phone: customer.phone ?? "", address: customer.address ?? "" }, b, false)));
});

// ---------------- The admin takes an online payment on an order: /api/admin/payment-gateways/pay ----------------
// The same box the customer uses, opened from the shop's own order page. With Admin permission on,
// any amount; off, the shop's rule, exactly as the customer would pay.

admin.get("/pay/options/:estimateId", async (req, res) => {
  const est = await prisma.estimate.findUnique({ where: { id: parseInt(String(req.params.estimateId), 10) || -1 } });
  if (!est) throw new HttpError(404, "Order not found");
  // not an order yet: what is asked for is what it takes to place it
  const view = { ...est, payFirst: est.payFirst || est.status === "NEW" || est.status === "QUOTED" };
  res.json(ok({ ...rangeFor(view, await getSettings(), true), claimed: 0, accounts: [], cod: false }));
});

admin.post("/pay/initiate", async (req, res) => {
  const b = parse(zInitiate, req.body);
  const est = await prisma.estimate.findUnique({ where: { id: b.estimateId }, include: { customer: { include: { user: true } } } });
  if (!est) throw new HttpError(404, "Order not found");
  const c = est.customer;
  const beforeOrder = est.status === "NEW" || est.status === "QUOTED";
  // the shop's own estimate being paid for is on its way to being an order: the payment places it
  const started = await startOnline({ ...est, payFirst: est.payFirst || beforeOrder }, { name: c.name, email: c.user?.email ?? "", phone: c.phone ?? "", address: c.address ?? "" }, b, true);
  if (beforeOrder && !est.needsQuote && !est.payFirst && est.source === "ADMIN") await prisma.estimate.update({ where: { id: est.id }, data: { payFirst: true } });
  res.json(ok(started));
});

/** How one online payment stands (the admin's payment box asks while the gateway window is open). */
admin.get("/pay/status/:id", async (req, res) => {
  const ep = await prisma.estimatePayment.findFirst({ where: { id: parseInt(String(req.params.id), 10) || -1, gatewayName: { not: null } } });
  if (!ep) throw new HttpError(404, "Payment not found");
  let outcome: Outcome;
  try { outcome = await confirm(ep, false); } catch (err) { console.error("[payment] status check failed:", err); outcome = "pending"; }
  res.json(ok({ outcome }));
});

admin.post("/pay/status/:id/abandon", async (req, res) => {
  const ep = await prisma.estimatePayment.findFirst({ where: { id: parseInt(String(req.params.id), 10) || -1, gatewayName: { not: null } } });
  if (!ep) throw new HttpError(404, "Payment not found");
  const outcome = await confirm(ep, false).catch((): Outcome => "pending");
  if (outcome === "pending") await prisma.estimatePayment.updateMany({ where: { id: ep.id, gatewayStatus: "PENDING" }, data: { gatewayStatus: "FAILED" } });
  res.json(ok({ outcome: outcome === "pending" ? "cancelled" : outcome }));
});

type Outcome = "success" | "failed" | "review" | "pending" | "cancelled" | "error";

/**
 * Find out from the gateway what happened to one online payment, and record it.
 *
 * The one place a payment is judged. The return page uses it, and so does the customer's
 * payment box while it waits, so a customer who paid and then closed the ShurjoPay window
 * before it came back is still paid. `final` is the return page: there a payment that is not
 * paid has failed. While waiting, not paid yet just means not paid yet.
 */
async function confirm(ep: { id: number; amount: unknown; gatewayName: string | null; gatewayRef: string | null; gatewayStatus: string | null }, final: boolean, paypalToken?: string): Promise<Outcome> {
  if (ep.gatewayStatus === "PAID") return "success";
  if (ep.gatewayStatus === "REVIEW") return "review";
  // A payment marked failed (the window was closed, someone sent a "cancelled" link) is asked about
  // again: the money may still have gone through on the gateway's page.
  const recheck = ep.gatewayStatus === "FAILED";
  if (recheck && (!ep.gatewayRef || ep.gatewayName === "paypal" || ep.gatewayName === "razorpay")) return "failed";
  const gw = ep.gatewayName ? await prisma.paymentGateway.findUnique({ where: { id: ep.gatewayName } }) : null;
  if (!gw || !hasKeys(gw) || !ep.gatewayRef) return "error";
  const cfg = cfgOf(gw);
  const expected = charge(n(ep.amount as never), gw.bdtPerUnit);
  // gateway rounding: one percent or half a unit, whichever is more (ShurjoPay drops the second decimal)
  const close = (got: number) => Math.abs(got - expected) <= Math.max(0.5, expected * 0.01);
  const from = recheck ? "FAILED" as const : "PENDING" as const;
  const mark = (status: string, ref?: string) => prisma.estimatePayment.updateMany({ where: { id: ep.id, gatewayStatus: from }, data: { gatewayStatus: status, ...(ref ? { gatewayRef: ref } : {}) } });

  let state: "paid" | "pending" | "failed", ref = ep.gatewayRef, got = 0;
  if (gw.id === "shurjopay") {
    const v = await verifyShurjoPayOrder(cfg, ep.gatewayRef);
    state = v.state; ref = v.transactionId; got = v.amount;
  } else if (gw.id === "aamarpay") {
    const v = await checkAamarPayPayment(cfg, ep.gatewayRef);
    state = v.state; ref = v.ref; got = v.amount;
  } else if (gw.id === "sslcommerz") {
    const v = await checkSslCommerzPayment(cfg, ep.gatewayRef);
    state = v.state; ref = v.ref; got = v.amount;
  } else if (gw.id === "stripe") {
    const v = await getStripeSession(cfg, ep.gatewayRef);
    state = v.state; ref = v.ref; got = v.amount;
  } else if (gw.id === "paypal") {
    // PayPal can only be settled from its return page, with the token it appends, which must be this payment's order
    if (!final || paypalToken !== ep.gatewayRef) return final ? "error" : "pending";
    const v = await capturePayPalOrder(cfg, ep.gatewayRef);
    state = v.paid ? "paid" : "failed"; ref = v.transactionId; got = v.amount;
  } else return "pending";

  if (state === "pending") return recheck ? "failed" : "pending";
  if (state === "failed") { if (final && !recheck) await mark("FAILED"); return "failed"; }
  if (!close(got)) {
    // money moved but not the amount we asked for: do not guess, leave it for the shop to look at
    await mark("REVIEW", ref);
    console.error(`[payment] amount mismatch on #${ep.id}: asked ${expected}, gateway says ${got}`);
    return "review";
  }
  await settle(ep.id, ref, from);
  const now = await prisma.estimatePayment.findUnique({ where: { id: ep.id }, select: { gatewayStatus: true } });
  return now?.gatewayStatus === "REVIEW" ? "review" : "success";
}

/**
 * Where a gateway sends the customer back to. Never trusts what comes with it: it asks the gateway.
 * ShurjoPay, PayPal and Stripe come back with a GET; aamarPay and SSLCommerz post a form, so both are accepted.
 */
const callback: RequestHandler = async (req, res) => {
  const front = (env.corsOrigins[0] ?? "http://localhost:3000").replace(/\/$/, "");
  // A payment opened in a popup comes back here inside that popup: it tells the site's window
  // how it went and closes. Anything else is sent on to the customer's orders as a page.
  const popup = req.originalUrl.includes("popup=1");
  const to = (s: Outcome) => {
    const page = `${front}/dashboard/orders?payment=${s}`;
    if (!popup) return res.redirect(page);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.send(`<!doctype html><meta charset="utf-8"><title>Payment</title><p style="font:15px system-ui;text-align:center;margin-top:40px">Done. You can close this window.</p><script>
var r=${JSON.stringify(s)},front=${JSON.stringify(front)},page=${JSON.stringify(page)};
try{if(window.opener&&!window.opener.closed){window.opener.postMessage({sasPayment:r},front);window.close()}else{location.replace(page)}}catch(e){location.replace(page)}
</script>`);
  };
  // ShurjoPay appends its own ?order_id=… to our return address, sometimes as a second "?",
  // which leaves ep reading "12?order_id=SP…". parseInt takes the number off the front.
  const epId = parseInt(String(req.query.ep ?? ""), 10);
  const spOrder = String(req.query.order_id ?? String(req.query.ep ?? "").split("order_id=")[1] ?? "");
  const cancelled = String(req.query.cancelled ?? "").startsWith("1") || String(req.query.ep ?? "").includes("cancelled=1");
  try {
    const ep = Number.isInteger(epId) ? await prisma.estimatePayment.findUnique({ where: { id: epId } })
      : spOrder ? await prisma.estimatePayment.findFirst({ where: { gatewayRef: spOrder, gatewayName: String(req.params.gateway) } }) : null;
    if (!ep || ep.gatewayName !== req.params.gateway) return to("error");
    if (cancelled && ep.gatewayStatus === "PENDING") {
      // never taken on the link's word: the gateway is asked first
      const now = await confirm(ep, false).catch((): Outcome => "pending");
      if (now !== "pending") return to(now);
      await prisma.estimatePayment.updateMany({ where: { id: ep.id, gatewayStatus: "PENDING" }, data: { gatewayStatus: "FAILED" } });
      return to("cancelled");
    }
    return to(await confirm(ep, true, String(req.query.token ?? "")));
  } catch (err) {
    console.error("[payment] callback failed:", err);
    return to("error");
  }
};
publicPaymentRouter.get("/callback/:gateway", callback);
publicPaymentRouter.post("/callback/:gateway", callback);

/** How much the customer may pay on one of their orders now, by the shop's rule. The payment box shows this. */
publicPaymentRouter.get("/options/:estimateId", requireAuth, async (req, res) => {
  const customer = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  const est = await prisma.estimate.findFirst({ where: { id: parseInt(String(req.params.estimateId), 10) || -1, customerId: customer?.id ?? -1 } });
  if (!est) throw new HttpError(404, "Order not found");
  const claimed = await pendingClaims(est.id);
  const st = await getSettings();
  // cash on delivery is a way to place an order that is still waiting for its payment
  res.json(ok({ ...payRange(est, st), cod: st.cashOnDelivery && est.payFirst && !claimed, claimed, accounts: await customerAccounts(), sendRange: payRange({ ...est, paidAmount: r2(n(est.paidAmount) + claimed) }, await getSettings()) }));
});

/**
 * "I will pay in cash when it is delivered." Only while the shop offers it (Settings → Payment
 * System → Cash on delivery). The order reaches the shop now, unpaid, marked cash on delivery;
 * the shop takes the cash at the door and adds it on the order.
 */
publicPaymentRouter.post("/cod", requireAuth, async (req, res) => {
  const b = parse(z.object({ estimateId: z.coerce.number().int().positive() }), req.body);
  if (!(await getSettings()).cashOnDelivery) throw bad("Cash on delivery is not offered now. Please choose another way to pay.");
  const customer = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  const est = customer ? await prisma.estimate.findFirst({ where: { id: b.estimateId, customerId: customer.id } }) : null;
  if (!est) throw new HttpError(404, "Order not found");
  if (!est.payFirst) return res.json(ok({ id: est.id }, "This order is already with the shop"));
  if (est.status !== "NEW" && est.status !== "QUOTED") throw bad("This order cannot be changed now");
  await prisma.estimate.update({ where: { id: est.id }, data: { cashOnDelivery: true } });
  let accepted = 0;
  await prisma.$transaction(async (tx) => {
    if (est.status === "QUOTED") accepted = est.id;
    else await tx.estimate.update({ where: { id: est.id }, data: { payFirst: false, adminSeenAt: null } });
  });
  // an accepted price becomes the order (wood out, work handed out, customer told)
  await confirmPaidQuote(accepted);
  res.json(ok({ id: est.id }, "Your order is placed. Please pay in cash when your door is delivered."));
});

/** Money the customer says they sent to the shop's account that the shop has not checked yet. */
async function pendingClaims(estimateId: number) {
  const a = await prisma.estimatePayment.aggregate({ where: { estimateId, gatewayStatus: "CLAIM" }, _sum: { amount: true } });
  return r2(n(a._sum.amount ?? 0));
}

/**
 * "I have sent the money to your bKash / bank": the customer gives the transaction ID. Nothing
 * counts yet. The shop checks it in its own account and approves it (Settings → Payment System),
 * and only then is it added, by the same rule as an online payment.
 */
publicPaymentRouter.post("/claim", requireAuth, async (req, res) => {
  const b = parse(z.object({
    estimateId: z.coerce.number().int().positive(),
    accountId: z.string().trim().min(1),
    amount: z.coerce.number().positive(),
    reference: z.string().trim().min(4, "Enter the transaction ID").max(60),
    sender: z.string().trim().max(60).nullish(),
  }), req.body);
  const account = (await customerAccounts()).find((a) => a.id === b.accountId);
  if (!account) throw bad("This account is not taking payments now. Please choose another way to pay.");
  const customer = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  const est = customer ? await prisma.estimate.findFirst({ where: { id: b.estimateId, customerId: customer.id } }) : null;
  if (!est) throw new HttpError(404, "Order not found");
  const acceptedQuote = est.status === "QUOTED" && est.payFirst;
  if (!PAYABLE.includes(est.status) && !acceptedQuote) throw bad("This order cannot take a payment now");
  if (est.needsQuote && est.status === "NEW") throw bad("The shop has to approve the price of your own carving before you can pay");
  const ref = b.reference.toUpperCase();
  // one transaction, one payment: the same ID cannot be claimed twice, on any order
  const used = await prisma.estimatePayment.findFirst({ where: { gatewayRef: ref, gatewayName: null, OR: [{ gatewayStatus: null }, { gatewayStatus: { in: ["CLAIM", "PAID"] } }] } });
  if (used) throw bad("This transaction ID has already been sent. If you paid again, enter the new transaction ID.");
  const claimed = await pendingClaims(est.id);
  const range = payRange({ ...est, paidAmount: r2(n(est.paidAmount) + claimed) }, await getSettings());
  if (range.due <= 0) throw bad(claimed > 0 ? "You have already sent the whole amount. The shop is checking it." : "This order is fully paid");
  const amount = r2(b.amount);
  if (amount > range.due + 0.005) throw bad(`Only ${range.due} is left to pay`);
  if (!amountAllowed(range, amount)) throw bad(range.fixed && range.fixed.length > 1 ? `Please send ${range.fixed[0]} (the advance) or ${range.fixed[1]} (the full amount)` : range.fixed ? `Please send ${range.fixed[0]}` : `Please send at least ${range.min}`);
  const ep = await prisma.estimatePayment.create({ data: {
    estimateId: est.id, amount, method: methodFor(account.type), gatewayStatus: "CLAIM", gatewayRef: ref,
    note: [`Sent to ${account.title} (${account.number})`, b.sender ? `from ${b.sender}` : null].filter(Boolean).join(", "),
  } });
  res.status(201).json(ok({ id: ep.id }, "Thank you. The shop will check your payment and confirm it soon."));
});

/** One of the logged-in customer's own online payments. */
async function myPayment(userId: number, id: string) {
  const customer = await prisma.customer.findUnique({ where: { userId } });
  const ep = await prisma.estimatePayment.findFirst({ where: { id: parseInt(id, 10) || -1, gatewayName: { not: null }, estimate: { customerId: customer?.id ?? -1 } } });
  if (!ep) throw new HttpError(404, "Payment not found");
  return ep;
}

/**
 * How one of my payments stands, asking the gateway while it is still open.
 * The payment box calls this every few seconds while the customer pays in the popup.
 */
publicPaymentRouter.get("/status/:id", requireAuth, async (req, res) => {
  const ep = await myPayment(req.user!.id, String(req.params.id));
  let outcome: Outcome;
  try { outcome = await confirm(ep, false); } catch (err) { console.error("[payment] status check failed:", err); outcome = "pending"; }
  res.json(ok({ outcome }));
});

/** The customer gave up on this attempt (closed the popup, pressed cancel). Only an unpaid one is dropped. */
publicPaymentRouter.post("/status/:id/abandon", requireAuth, async (req, res) => {
  const ep = await myPayment(req.user!.id, String(req.params.id));
  // ask one last time: closing the window right after paying must not throw the payment away
  const outcome = await confirm(ep, false).catch((): Outcome => "pending");
  if (outcome === "pending") await prisma.estimatePayment.updateMany({ where: { id: ep.id, gatewayStatus: "PENDING" }, data: { gatewayStatus: "FAILED" } });
  res.json(ok({ outcome: outcome === "pending" ? "cancelled" : outcome }));
});

/** Razorpay's checkout runs in the browser, which posts the signed result here. */
publicPaymentRouter.post("/verify/razorpay", requireAuth, async (req, res) => {
  const b = parse(z.object({ epId: z.coerce.number().int().positive(), razorpayOrderId: z.string(), razorpayPaymentId: z.string(), razorpaySignature: z.string() }), req.body);
  const customer = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  const ep = await prisma.estimatePayment.findFirst({ where: { id: b.epId, gatewayName: "razorpay", estimate: { customerId: customer?.id ?? -1 } } });
  if (!ep || ep.gatewayRef !== b.razorpayOrderId) throw new HttpError(404, "Payment not found");
  if (ep.gatewayStatus === "PAID") return res.json(ok({ estimateId: ep.estimateId }, "Already recorded"));
  const gw = await prisma.paymentGateway.findUnique({ where: { id: "razorpay" } });
  if (!gw?.keySecret || !verifyRazorpaySignature(gw.keySecret, b.razorpayOrderId, b.razorpayPaymentId, b.razorpaySignature)) throw bad("The payment could not be verified");
  await settle(ep.id, b.razorpayPaymentId);
  res.json(ok({ estimateId: ep.estimateId }, "Payment received"));
});
