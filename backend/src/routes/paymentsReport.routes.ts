import { Router } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { z } from "zod";
import { bad, HttpError, ok, parse, zMoney } from "../lib/http";
import { formatMoney, n, r2 } from "../lib/money";
import { confirmPaidQuote, reachShopIfPaid } from "../lib/confirmOrder";
import { neededToPlace } from "../lib/payRule";
import { MSG, notify, sendSms } from "../lib/notify";
import { settle } from "./payments.routes";
import { ADMIN_OFF, adminMayHandle } from "../lib/payAccounts";
import { dayIn, nextDay, startOfDayIn } from "../lib/shopTime";
import { getSettings } from "./settings.routes";

/**
 * Money in from customers: every payment on every order, cash the shop typed in and online
 * payments alike. /api/admin/payments
 */
const r = Router();

/** YYYY-MM-DD, n days earlier, by calendar arithmetic. */
const daysBefore = (ymd: string, k: number) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d - k)).toISOString().slice(0, 10); };
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const NAMES: Record<string, string> = { CASH: "Cash", BKASH: "bKash", NAGAD: "Nagad", BANK: "Bank", LC: "LC", OTHER: "Other" };
const GATEWAYS: Record<string, string> = { shurjopay: "ShurjoPay", aamarpay: "aamarPay", sslcommerz: "SSLCommerz", paypal: "PayPal", razorpay: "Reasonable Pay", stripe: "Stripe" };
/** How a payment came in, as the shop would say it: "Cash", "bKash", "ShurjoPay (online)". */
const methodOf = (p: { method: string; gatewayName: string | null }) =>
  p.gatewayName ? `${GATEWAYS[p.gatewayName] ?? p.gatewayName} (online)` : NAMES[p.method] ?? p.method;

/**
 * The date range asked for, defaulting to the last 30 days including today, in the shop's
 * time zone: a payment at 1am in Dhaka belongs to that day, not to UTC's yesterday.
 */
async function range(q: Record<string, unknown>) {
  const tz = (await getSettings()).timeZone;
  const today = dayIn(new Date(), tz);
  const to = typeof q.to === "string" && YMD.test(q.to) ? q.to : today;
  const from = typeof q.from === "string" && YMD.test(q.from) ? q.from : daysBefore(today, 29);
  if (from > to) throw bad("The start date is after the end date");
  // up to, and including, the whole of the last day
  return { tz, today, from, to, where: { gte: startOfDayIn(from, tz), lt: startOfDayIn(nextDay(to), tz) } };
}

/** received = money that counts; review = online payments whose amount needs a check; attempts = online payments that never finished. */
const STATUS: Record<string, Prisma.EstimatePaymentWhereInput> = {
  received: { OR: [{ gatewayStatus: null }, { gatewayStatus: "PAID" }] },
  review: { gatewayStatus: "REVIEW" },
  attempts: { gatewayStatus: { in: ["PENDING", "FAILED"] } },
};

r.get("/", async (req, res) => {
  const { from, to, where: paidAt } = await range(req.query);
  const status = STATUS[String(req.query.status ?? "received")] ? String(req.query.status ?? "received") : "received";
  const q = String(req.query.q ?? "").trim();
  const rows = await prisma.estimatePayment.findMany({
    where: {
      AND: [STATUS[status], { paidAt }],
      ...(q ? { estimate: { OR: [{ estimateNo: { contains: q, mode: "insensitive" } }, { customer: { name: { contains: q, mode: "insensitive" } } }, { customer: { phone: { contains: q } } }] } } : {}),
    },
    include: { estimate: { select: { id: true, estimateNo: true, customer: { select: { name: true, phone: true } } } } },
    orderBy: { paidAt: "desc" }, take: 1000,
  });
  res.json(ok({
    from, to, status,
    total: r2(rows.reduce((a, p) => a + n(p.amount), 0)),
    rows: rows.map((p) => ({
      id: p.id, paidAt: p.paidAt, amount: p.amount, method: methodOf(p), online: !!p.gatewayName, gatewayStatus: p.gatewayStatus,
      ref: p.gatewayRef, note: p.note, estimateId: p.estimate.id, estimateNo: p.estimate.estimateNo,
      customer: p.estimate.customer.name, phone: p.estimate.customer.phone,
    })),
  }));
});

/** Money received per day, split by how it came in. Days with nothing are listed too, so a gap is visible. */
r.get("/daily", async (req, res) => {
  const { tz, today: todayYmd, from, to, where: paidAt } = await range(req.query);
  const rows = await prisma.estimatePayment.findMany({ where: { AND: [STATUS.received, { paidAt }] }, select: { paidAt: true, amount: true, method: true, gatewayName: true } });
  const methods = new Set<string>();
  const byDay = new Map<string, { count: number; total: number; by: Record<string, number> }>();
  for (let d = from; d <= to; d = nextDay(d)) byDay.set(d, { count: 0, total: 0, by: {} });
  for (const p of rows) {
    const d = byDay.get(dayIn(p.paidAt, tz));
    if (!d) continue;
    const m = methodOf(p);
    methods.add(m);
    d.count += 1; d.total = r2(d.total + n(p.amount)); d.by[m] = r2((d.by[m] ?? 0) + n(p.amount));
  }
  let days = [...byDay.entries()].map(([date, v]) => ({ date, end: date, ...v }));
  // ?group=week: the shop's week, Saturday to Friday, each row keyed by its Saturday
  if (req.query.group === "week") {
    const weeks = new Map<string, { date: string; end: string; count: number; total: number; by: Record<string, number> }>();
    for (const d of days) {
      const key = daysBefore(d.date, (new Date(`${d.date}T12:00:00Z`).getUTCDay() + 1) % 7);
      // a week cut off by the start of the range is labelled from its first day in the range
      const w = weeks.get(key) ?? { date: d.date, end: d.date, count: 0, total: 0, by: {} };
      w.end = d.date; w.count += d.count; w.total = r2(w.total + d.total);
      for (const [m, v] of Object.entries(d.by)) w.by[m] = r2((w.by[m] ?? 0) + v);
      weeks.set(key, w);
    }
    days = [...weeks.values()];
  }
  days.reverse();
  const totals = { count: rows.length, total: r2(rows.reduce((a, p) => a + n(p.amount), 0)), by: {} as Record<string, number> };
  for (const d of days) for (const [m, v] of Object.entries(d.by)) totals.by[m] = r2((totals.by[m] ?? 0) + v);
  const today = byDay.get(todayYmd);
  res.json(ok({ from, to, timeZone: tz, methods: [...methods].sort(), days, totals, today: today ?? { count: 0, total: 0, by: {} } }));
});

// ---------------- Money received outside the website ----------------
// Cash at the shop, a bank transfer, bKash or Nagad sent to the shop's own number, another account:
// the admin records it against the customer's invoice number. Only while Settings → Payment
// System → "Payments received outside the website" is on. The same rule as an online payment
// decides whether a waiting order now reaches the shop (lib/confirmOrder.ts → reachShopIfPaid).

async function manualOn() {
  if (!(await adminMayHandle())) throw new HttpError(403, ADMIN_OFF);
}

/**
 * Only orders the shop actually has: placed (not waiting for the customer's payment), not cancelled,
 * and not a carving request that is still being priced. What has not become an order, the admin does not see.
 */
const PLACED = {
  payFirst: false,
  status: { in: ["NEW", "CONFIRMED", "IN_PRODUCTION", "READY", "DELIVERED", "COMPLETED"] },
  NOT: { customDesignSvg: { not: null }, status: "NEW" },
} satisfies Prisma.EstimateWhereInput;

/** One order by its invoice number, with what is paid and what the rule still asks for. */
async function byInvoice(no: string) {
  const e = await prisma.estimate.findFirst({ where: { estimateNo: no.trim().toUpperCase(), ...PLACED }, include: { customer: { select: { name: true, phone: true } } } });
  if (!e) throw new HttpError(404, `No order with invoice number ${no.trim()}`);
  return e;
}
const summary = async (e: Awaited<ReturnType<typeof byInvoice>>) => {
  const s = await getSettings();
  const total = n(e.grandTotal), paid = n(e.paidAmount);
  const needed = neededToPlace(e, s);
  return {
    id: e.id, estimateNo: e.estimateNo, customer: e.customer.name, phone: e.customer.phone, status: e.status,
    /** waiting for its payment: the shop does not see it in Orders yet */
    awaitingPayment: e.payFirst, total, paid, due: r2(total - paid),
    /** how much more until a waiting order reaches the shop (0 once it is there) */
    toPlace: e.payFirst ? Math.max(0, r2(needed - paid)) : 0,
    rule: s.payRule, percent: s.payPercent,
  };
};

/**
 * Find an order by anything the shop has to hand: the invoice number, the customer's phone or
 * name, or the transaction ID of money already recorded on it. Newest first.
 */
r.get("/manual/search", async (req, res) => {
  await manualOn();
  const q = String(req.query.q ?? "").trim();
  if (q.length < 2) throw bad("Type at least 2 letters or numbers");
  const digits = q.replace(/\D/g, "");
  const list = await prisma.estimate.findMany({
    where: { ...PLACED, OR: [
      { estimateNo: { contains: q, mode: "insensitive" } },
      { customer: { name: { contains: q, mode: "insensitive" } } },
      ...(digits.length >= 4 ? [{ customer: { phone: { contains: digits.length > 10 ? digits.slice(-10) : digits } } }] : []),
      { payments: { some: { gatewayRef: { equals: q, mode: "insensitive" } } } },
    ] },
    include: { customer: { select: { name: true, phone: true } } }, orderBy: { createdAt: "desc" }, take: 12,
  });
  res.json(ok(await Promise.all(list.map(summary))));
});

r.get("/manual/lookup", async (req, res) => {
  await manualOn();
  const no = String(req.query.no ?? "");
  if (!no.trim()) throw bad("Enter the invoice number");
  res.json(ok(await summary(await byInvoice(no))));
});

r.post("/manual", async (req, res) => {
  await manualOn();
  const b = parse(z.object({
    estimateNo: z.string().trim().min(1, "Enter the invoice number"),
    amount: zMoney.positive("Enter the amount received"),
    method: z.enum(["CASH", "BANK", "BKASH", "NAGAD", "OTHER"]).default("CASH"),
    /** the bank or bKash transaction id, the sender's number, who handed it over… */
    reference: z.string().trim().max(200).nullish(),
    paidAt: z.coerce.date().optional(),
  }), req.body);
  const found = await byInvoice(b.estimateNo);
  let accepted = 0;
  const e = await prisma.$transaction(async (tx) => {
    const cur = await tx.estimate.findUniqueOrThrow({ where: { id: found.id } });
    if (cur.status === "CANCELLED") throw bad(`${cur.estimateNo} is cancelled, so it cannot take a payment`);
    const due = r2(n(cur.grandTotal) - n(cur.paidAmount));
    if (due <= 0) throw bad(`${cur.estimateNo} is already fully paid`);
    if (b.amount > due + 0.005) throw bad(`Only ${due} is due on ${cur.estimateNo}`);
    await tx.estimatePayment.create({ data: {
      estimateId: cur.id, amount: b.amount, method: b.method, paidAt: b.paidAt ?? new Date(),
      gatewayRef: b.reference ? b.reference.toUpperCase().slice(0, 60) : null,
      note: ["Recorded by the shop", b.reference].filter(Boolean).join(": "),
    } });
    const up = await tx.estimate.update({ where: { id: cur.id }, data: { paidAmount: { increment: b.amount } } });
    accepted = await reachShopIfPaid(tx, up);
    return up;
  });
  // the customer hears that their money arrived (a failed text never fails the payment)
  const s = await getSettings();
  const amount = formatMoney(b.amount, s.currency);
  try {
    const msg = MSG.paymentReceived(e.estimateNo, amount);
    const noteId = await notify(prisma, e.customerId, e.id, msg);
    await sendSms(prisma, noteId, found.customer.phone, msg.bodyBn);
  } catch (err) { console.error("[payment] could not tell the customer:", err); }
  await confirmPaidQuote(accepted);
  const after = await summary(await byInvoice(e.estimateNo));
  const placedNow = found.payFirst && !after.awaitingPayment;
  res.status(201).json(ok(after, placedNow
    ? `${amount} added. ${e.estimateNo} has reached the shop: it is in Orders now.`
    : after.awaitingPayment ? `${amount} added. ${e.estimateNo} still needs ${formatMoney(after.toPlace, s.currency)} before it reaches the shop.`
    : `${amount} added to ${e.estimateNo}.`));
});

// ---------------- Money customers say they sent to the shop's accounts ----------------
// Waiting for the shop to look in its own bKash / bank and say yes or no. Nothing counts until yes.

const CLAIM_INCLUDE = { estimate: { select: { id: true, estimateNo: true, status: true, payFirst: true, grandTotal: true, paidAmount: true, customer: { select: { name: true, phone: true } } } } } as const;

r.get("/claims", async (_req, res) => {
  const rows = await prisma.estimatePayment.findMany({ where: { gatewayStatus: "CLAIM" }, include: CLAIM_INCLUDE, orderBy: { createdAt: "asc" } });
  res.json(ok(rows.map((p) => ({
    id: p.id, amount: n(p.amount), method: NAMES[p.method] ?? p.method, reference: p.gatewayRef, note: p.note, at: p.createdAt,
    estimateNo: p.estimate.estimateNo, customer: p.estimate.customer.name, phone: p.estimate.customer.phone,
    awaitingPayment: p.estimate.payFirst, due: r2(n(p.estimate.grandTotal) - n(p.estimate.paidAmount)),
  }))));
});

/** The shop found the money in its account: it counts now, and the rule decides if the order reaches the shop. */
r.post("/claims/:id/approve", async (req, res) => {
  await manualOn();
  const p = await prisma.estimatePayment.findUnique({ where: { id: parseInt(String(req.params.id), 10) || -1 }, include: CLAIM_INCLUDE });
  if (!p || p.gatewayStatus !== "CLAIM") throw new HttpError(404, "This payment has already been dealt with");
  if (p.estimate.status === "CANCELLED") throw bad(`${p.estimate.estimateNo} is cancelled. Reject this payment and return the money to the customer.`);
  const due = r2(n(p.estimate.grandTotal) - n(p.estimate.paidAmount));
  if (n(p.amount) > due + 0.005) throw bad(`Only ${due} is due on ${p.estimate.estimateNo} now, less than this payment. Check it, then add the right amount by hand.`);
  const wasWaiting = p.estimate.payFirst;
  if (!(await settle(p.id, p.gatewayRef ?? "", "CLAIM"))) throw new HttpError(409, "This payment has already been dealt with");
  const s = await getSettings();
  const amount = formatMoney(n(p.amount), s.currency);
  try {
    const msg = MSG.paymentReceived(p.estimate.estimateNo, amount);
    const noteId = await notify(prisma, (await prisma.estimate.findUniqueOrThrow({ where: { id: p.estimate.id } })).customerId, p.estimate.id, msg);
    await sendSms(prisma, noteId, p.estimate.customer.phone, msg.bodyBn);
  } catch (err) { console.error("[payment] could not tell the customer:", err); }
  const after = await prisma.estimate.findUniqueOrThrow({ where: { id: p.estimate.id } });
  res.json(ok(null, wasWaiting && !after.payFirst
    ? `${amount} approved. ${p.estimate.estimateNo} has reached the shop: it is in Orders now.`
    : after.payFirst ? `${amount} approved. ${p.estimate.estimateNo} still needs ${formatMoney(Math.max(0, r2(neededToPlace(after, s) - n(after.paidAmount))), s.currency)} before it reaches the shop.`
    : `${amount} approved and added to ${p.estimate.estimateNo}.`));
});

/** Not in the shop's account: nothing is added, and the customer is told to check. */
r.post("/claims/:id/reject", async (req, res) => {
  await manualOn();
  const p = await prisma.estimatePayment.findUnique({ where: { id: parseInt(String(req.params.id), 10) || -1 }, include: CLAIM_INCLUDE });
  if (!p || p.gatewayStatus !== "CLAIM") throw new HttpError(404, "This payment has already been dealt with");
  const done = await prisma.estimatePayment.updateMany({ where: { id: p.id, gatewayStatus: "CLAIM" }, data: { gatewayStatus: "REJECTED" } });
  if (!done.count) throw new HttpError(409, "This payment has already been dealt with");
  const amount = formatMoney(n(p.amount), (await getSettings()).currency);
  try {
    const msg = MSG.paymentRejected(p.estimate.estimateNo, amount);
    const noteId = await notify(prisma, (await prisma.estimate.findUniqueOrThrow({ where: { id: p.estimate.id } })).customerId, p.estimate.id, msg);
    await sendSms(prisma, noteId, p.estimate.customer.phone, msg.bodyBn);
  } catch (err) { console.error("[payment] could not tell the customer:", err); }
  res.json(ok(null, `Rejected. The customer has been asked to check the transaction ID.`));
});

export default r;
