import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { bad, HttpError, idParam, ok, parse, zPhone } from "../lib/http";
import { n, r2, type Num } from "../lib/money";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { removeCustomerPhoto, saveCustomerPhoto } from "../lib/customerPhoto";
import { createEstimate, customCarving, doorInput, isWork, quote, withCustomCarving } from "./estimates.routes";
import { getSettings } from "./settings.routes";
import { payRange } from "../lib/payRule";
import { confirmByCustomer, onlinePaymentOn, PAY_WINDOW_MS, textConfirmation } from "../lib/confirmOrder";
import { REAL_PAYMENT } from "./payments.routes";

const r = Router();

/**
 * How to reach the shop - the name, phone and address from Price Settings. Public
 * information anyway; the customer's account uses it for its Call and WhatsApp buttons.
 */
/** How much the shop asks for before an order is placed, for the messages: " in full", " a 50% advance", "". */
async function payWords() {
  const s = await getSettings();
  return s.payRule === "PERCENT" ? ` a ${s.payPercent}% advance` : s.payRule === "ANY" ? "" : " in full";
}

r.get("/shop", async (_req, res) => {
  const s = await getSettings();
  res.json(ok({
    name: s.companyName, phone: s.companyPhone ?? null, email: s.companyEmail ?? null, address: s.companyAddress ?? null, logo: s.companyLogo ?? null,
    country: s.shopCountry, timeZone: s.timeZone, currency: s.currency, language: s.defaultLanguage,
    payRule: s.payRule, payPercent: s.payPercent, payMinimum: s.payMinimum, cod: s.cashOnDelivery,
  }));
});

/** Everything the Door Designer needs. Only SELL prices are exposed here. */
r.get("/designer", async (_req, res) => {
  const [s, stocks, colors, designs] = await Promise.all([
    getSettings(),
    prisma.woodStock.findMany({ where: { woodType: { active: true } }, include: { woodType: true, batches: { where: { status: { not: "DONE" } } } } }),
    prisma.color.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
    // A customer's photo stays private to its own estimate until the owner adds it to the gallery.
    prisma.doorDesign.findMany({ where: { active: true, visibility: "LIBRARY" }, orderBy: { sortOrder: "asc" } }),
  ]);
  res.json(ok({
    settings: {
      doorThicknessInch: s.doorThicknessInch, frameWidthInch: s.frameWidthInch, frameThicknessInch: s.frameThicknessInch, wastagePercent: s.wastagePercent,
      minHeightFt: s.minHeightFt, maxHeightFt: s.maxHeightFt, singleMinWidthFt: s.singleMinWidthFt, singleMaxWidthFt: s.singleMaxWidthFt,
      doubleMinWidthFt: s.doubleMinWidthFt, doubleMaxWidthFt: s.doubleMaxWidthFt,
    },
    woods: stocks
      .map((st) => ({ id: st.id, nameEn: st.woodType.nameEn, nameBn: st.woodType.nameBn, source: st.source, sellingPricePerCft: st.sellingPricePerCft, availableCft: r2(st.batches.reduce((a, b) => a + n(b.remainingCft), 0)) }))
      .filter((w) => w.availableCft > 0),
    colors: colors.map((c) => ({ id: c.id, type: c.type, nameEn: c.nameEn, nameBn: c.nameBn, colorCode: c.colorCode, isToneOnTone: c.isToneOnTone, suggestions: c.suggestions, sellSingle: c.sellSingle, sellDouble: c.sellDouble })),
    designs: designs.map((d) => ({ id: d.id, key: d.key, nameEn: d.nameEn, nameBn: d.nameBn, noteEn: d.noteEn, noteBn: d.noteBn, svgUrl: d.svgUrl, allowDouble: d.allowDouble, sellSingle: r2(n(d.sellSingle) + n(d.labourSellSingle)), sellDouble: r2(n(d.sellDouble) + n(d.labourSellDouble)) })),
  }));
});

/**
 * Public quote: sell side only.
 *
 * Cost, margin and what the shop pays its carvers are never in this response. The customer
 * sees the price of each thing and the total, and nothing about how it was arrived at.
 *
 * A carving the customer traced from their own photo is priced here too, from the shop's
 * own gallery, and comes back flagged `estimated` - the website leans on that flag to say
 * out loud that this one figure is not final.
 */
r.post("/quote", async (req, res) => {
  const b = parse(doorInput.omit({ wastagePercent: true }).extend({ custom: customCarving.nullish() }), req.body);
  const q = await quote(prisma, b);
  let estimated = false;
  if (b.custom && !b.designId) {
    const out = await withCustomCarving(prisma, q.calc, b.custom, b.doorType === "DOUBLE", (b.custom.name ?? "").trim() || "Your carving");
    estimated = out.est.total > 0;
  }
  res.json(ok({
    doorCft: q.calc.doorCft, frameCft: q.calc.frameCft, totalCft: q.calc.totalCft, bigDoor: q.calc.bigDoor, enoughStock: q.enoughStock,
    // Materials one by one, labour as one figure - the same split the customer's own page
    // and the printed sheet use. See customerLines below for why.
    lines: [
      ...q.calc.lines.filter((l) => l.type !== "LABOUR").map((l) => ({ type: l.type, name: l.name, sell: l.sell, estimated: l.name.endsWith("(estimate)") })),
      ...(() => {
        const work = q.calc.lines.filter((l) => l.type === "LABOUR");
        const sell = r2(work.reduce((a, l) => a + n(l.sell), 0));
        return sell > 0 ? [{ type: "LABOUR", name: "Labour (all work)", sell, estimated: work.some((l) => l.name.endsWith("(estimate)")) }] : [];
      })(),
    ],
    total: q.calc.totalSell,
    /** True when one line on this quote is an estimate the shop has not confirmed. */
    estimated,
  }));
});

/** Website "Order korte chai" (logged in or guest) */
r.post("/orders", optionalAuth, async (req, res) => {
  // (the wastage is the shop's own figure: a customer's order always uses the default)
  const b = parse(doorInput.omit({ wastagePercent: true }).extend({
    customer: z.object({ name: z.string().trim().min(2), phone: zPhone, address: z.string().trim().nullish() }),
    note: z.string().trim().max(1000).nullish(),
    advance: z.coerce.number().min(0).optional(),
    paymentMethod: z.enum(["BKASH", "NAGAD", "BANK", "CASH"]).optional(),
    trxId: z.string().trim().max(60).nullish(),
    /** A carving traced from the customer's own photo, if they used one. */
    custom: customCarving.nullish(),
    /**
     * The photo that carving was traced from, as a data URL the browser already shrank.
     * Only on the order, never on /quote: the quote is re-asked on every change in the
     * designer, and a photo has nothing to do with the price.
     */
    photo: z.string().max(3_000_000).nullish(),
  }), req.body);
  // Online payments are not verified here: they are written into the note so the admin can check and add the payment.
  const { advance, paymentMethod, trxId, custom, photo, ...order } = b;
  const payNote = advance && advance > 0 ? `Customer reports payment: ${advance} taka via ${paymentMethod ?? "CASH"}${trxId ? ` (TrxID ${trxId})` : ""}. Please verify and add it in Payments.` : null;
  /**
   * The shop owner using their own website is not a customer.
   *
   * The review step exists for one reason: a carving nobody has priced, ordered by someone
   * who cannot price it. The owner can. When they sit with a customer and build the door on
   * the public site - which is the version with no cost on screen, so it is the one to turn
   * towards a customer - there is nobody to wait for. So the request skips the review and is
   * an ordinary estimate they can price and confirm from the panel straight away.
   */
  const byAdmin = req.user?.role === "SUPER_ADMIN";
  // With online payment on, a door from the gallery is only an order once it is paid, and paying needs an account.
  const canPay = await onlinePaymentOn();
  const payOnline = !byAdmin && canPay;
  if (payOnline && !custom && !req.user) throw new HttpError(401, "Please log in to place an order. Orders are paid online from your account.");
  // Written before the estimate so a bad file is refused before anything is created, and
  // taken away again if the estimate does not come to keep it.
  const photoUrl = custom && photo ? saveCustomerPhoto(photo) : null;
  const e = await createEstimate({
    ...order,
    custom: custom ?? null,
    customDesignSourceUrl: photoUrl,
    skipReview: byAdmin,
    note: [order.note, payNote].filter(Boolean).join("\n") || null,
    source: "WEBSITE", userId: req.user?.id,
  }).catch((err) => { removeCustomerPhoto(photoUrl); throw err; });
  // Gallery door, logged-in customer, online payment available: the shop hears about it when it is paid.
  const payFirst = payOnline && !!req.user && !e.needsQuote;
  // The owner ordering from the public page follows the same rule: it is the shop's order, waiting for its payment.
  const shopPays = byAdmin && !e.needsQuote && (canPay || (await getSettings()).manualPayments);
  if (payFirst) await prisma.estimate.update({ where: { id: e.id }, data: { payFirst: true } });
  if (shopPays) await prisma.estimate.update({ where: { id: e.id }, data: { payFirst: true, source: "ADMIN" } });
  // the carving was not kept (nothing in the gallery to price it against), so neither is its photo
  if (photoUrl && e.customDesignSourceUrl !== photoUrl) removeCustomerPhoto(photoUrl);
  res.status(201).json(ok(
    { id: e.id, estimateNo: e.estimateNo, total: e.grandTotal, needsQuote: e.needsQuote, payFirst: payFirst || shopPays, byAdmin: shopPays },
    shopPays ? "Saved. Take the payment to place the order."
    : payFirst
      ? `Your order is saved. It goes to the shop as soon as you pay online${await payWords()}.`
      : e.needsQuote
      ? "Request sent. Your carving has never been priced before, so we will check it and send you the final price."
      : "Your request has been sent. We will contact you soon.",
  ));
});

r.post("/book-visit", optionalAuth, async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2), phone: zPhone, address: z.string().trim().nullish(), preferredDate: z.coerce.date().nullish(), note: z.string().trim().max(1000).nullish() }), req.body);
  const customer = await prisma.customer.upsert({ where: { phone: b.phone }, update: {}, create: { name: b.name, phone: b.phone, address: b.address } });
  res.status(201).json(ok(await prisma.bookVisitRequest.create({ data: { ...b, customerId: customer.id } }), "Visit request sent"));
});

/** Website text, images, hidden sections, portfolio (public) */
r.get("/content", async (req, res) => {
  const items = await prisma.siteContent.findMany({ where: req.query.page ? { page: String(req.query.page) } : {}, orderBy: { sortOrder: "asc" } });
  res.json(ok(items));
});

/**
 * The price list as the customer is shown it: every material on its own line, and all the
 * labour on one.
 *
 * Wood, the door colour, the carving, the carving colour - a customer can look at each of
 * those, see what it is, and decide they want a cheaper wood or no carving. That is a real
 * choice and the price beside it helps them make it. Labour is not like that. The shop's
 * working split - so much for the carving hand, so much for making, so much for polish -
 * is how the SHOP prices a door, and handing it over invites an argument about each piece
 * ("why is polishing that much?") over a number the customer cannot change anyway: they
 * cannot buy a door with the polishing left out. So it goes out as one figure, which is
 * the one thing about it they can actually weigh.
 *
 * Nothing is hidden and nothing is moved: every taka is still in the total, and the shop's
 * own screen keeps the full split, line by line, with the crew on each.
 */
const customerLines = (lines: { type: string; name: string; sell: Num }[]) => {
  const out = lines.filter((l) => l.type !== "LABOUR").map((l) => ({ name: l.name, nameBn: null as string | null, sell: l.sell }));
  const work = r2(lines.filter((l) => l.type === "LABOUR").reduce((a, l) => a + n(l.sell), 0));
  if (work > 0) out.push({ name: "Labour (all work)", nameBn: "মিস্ত্রি খরচ (সব মিলিয়ে)", sell: work });
  return out;
};

/** Logged-in customer: own estimates (sell side only, read-only) */
r.get("/my/estimates", requireAuth, async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (!c) return res.json(ok([]));
  const list = await prisma.estimate.findMany({ where: { customerId: c.id }, include: { lines: { orderBy: { sortOrder: "asc" } }, payments: { where: { OR: [REAL_PAYMENT, { gatewayStatus: "CLAIM" }] } } }, orderBy: { createdAt: "desc" } });
  res.json(ok(list.map((e) => ({
    id: e.id, estimateNo: e.estimateNo, status: e.status, createdAt: e.createdAt, doorType: e.doorType, heightFt: e.heightFt, widthFt: e.widthFt,
    woodName: e.woodName, doorColorName: e.doorColorName, doorColorCode: e.doorColorCode, designKey: e.designKey, designName: e.designName, designSvgUrl: e.designSvgUrl, designColorName: e.designColorName, designColorCode: e.designColorCode,
    // the carving they traced themselves, so their own page can draw the door they designed
    customDesignSvg: e.customDesignSvg, customDesignName: e.customDesignName,
    confirmedBy: e.confirmedBy, confirmedAt: e.confirmedAt, payFirst: e.payFirst, cashOnDelivery: e.cashOnDelivery,
    // money they sent to the shop's account that the shop has not checked yet
    claims: e.payments.filter((p) => p.gatewayStatus === "CLAIM").map((p) => ({ amount: p.amount, method: p.method, ref: p.gatewayRef, at: p.createdAt })),
    needsQuote: e.needsQuote, quotedAt: e.quotedAt,
    withFrame: e.withFrame, withFitting: e.withFitting, withDelivery: e.withDelivery, totalCft: e.totalCft,
    lines: customerLines(e.lines), discount: e.discount, grandTotal: e.grandTotal, paidAmount: e.paidAmount,
    due: r2(n(e.grandTotal) - n(e.paidAmount)), payments: e.payments.filter((p) => p.gatewayStatus !== "CLAIM").map((p) => ({ amount: p.amount, method: p.gatewayName ? `Online (${({ shurjopay: "ShurjoPay", aamarpay: "aamarPay", sslcommerz: "SSLCommerz", paypal: "PayPal", razorpay: "Reasonable Pay", stripe: "Stripe" } as Record<string, string>)[p.gatewayName] ?? p.gatewayName})` : p.method, paidAt: p.paidAt })),
    /**
     * How their door is coming along - and deliberately nothing more.
     *
     * The shop's own screen shows how many men each job takes and which of them is on it.
     * None of that is here. A customer who is told "3 men, 4 days" has been handed the
     * shop's cost structure and an invitation to argue about it, and has been promised a
     * headcount the shop may have to change on the day. What they actually want to know is
     * where their door has got to, so that is what they get: the job, and whether it is
     * waiting, being done, or finished. No names, no numbers, no dates that were guesses.
     */
    steps: e.status === "CONFIRMED" || e.status === "IN_PRODUCTION" || e.status === "READY" || e.status === "DELIVERED" || e.status === "COMPLETED"
      ? e.lines.filter(isWork)
        .map((l) => ({ job: l.name.replace(/^Carving labour: /, "Carving: "), state: l.doneAt ? "DONE" : l.startedAt ? "DOING" : "TODO", doneAt: l.doneAt }))
      : [],
  }))));
});
/**
 * What the shop has told this customer, newest first.
 *
 * The same rows a text message was made from, so a customer whose phone missed the SMS -
 * or a shop with no gateway at all - still has the message. Reading them marks them read.
 */
r.get("/my/notifications", requireAuth, async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (!c) return res.json(ok([]));
  const list = await prisma.notification.findMany({ where: { customerId: c.id }, orderBy: { id: "desc" }, take: 50, include: { estimate: { select: { estimateNo: true } } } });
  res.json(ok(list.map((x) => ({
    id: x.id, titleEn: x.titleEn, titleBn: x.titleBn, bodyEn: x.bodyEn, bodyBn: x.bodyBn,
    estimateNo: x.estimate?.estimateNo ?? null, createdAt: x.createdAt, readAt: x.readAt,
  }))));
});

/**
 * The little numbers on the customer's links - like the count on a messages app, so they
 * can see from the site header that the shop has said something without going in to look.
 *
 *  - updates:   messages from the shop they have not seen yet (price sent, work started,
 *               door ready, delivered...).
 *  - orders:    doors with something new on them - an unseen message, or a final price
 *               still waiting on their yes. That second kind keeps counting after it is
 *               seen, because it is not news, it is a question only they can answer.
 *  - attention: everything at once, for the one number on the site header.
 *
 * Counts only: the messages themselves come from /my/notifications. Cheap enough to be
 * asked every minute.
 */
r.get("/my/unread", requireAuth, async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (!c) return res.json(ok({ updates: 0, orders: 0, attention: 0, payDue: 0 }));
  const since = new Date(Date.now() - PAY_WINDOW_MS);
  const [unread, quoted, owing, waiting, gateways] = await Promise.all([
    prisma.notification.findMany({ where: { customerId: c.id, readAt: null }, select: { estimateId: true } }),
    prisma.estimate.findMany({ where: { customerId: c.id, status: "QUOTED" }, select: { id: true } }),
    // real orders the shop has, still owing
    prisma.estimate.findMany({ where: { customerId: c.id, payFirst: false, status: { in: ["CONFIRMED", "IN_PRODUCTION", "READY", "DELIVERED"] } }, select: { grandTotal: true, paidAmount: true } }),
    // the newest order waiting for its payment. Only that one: three checkouts left unpaid are one
    // door the customer still wants, not three to add up (the others lapse after a day anyway).
    prisma.estimate.findFirst({ where: { customerId: c.id, payFirst: true, OR: [{ status: "NEW", createdAt: { gte: since } }, { status: "QUOTED", updatedAt: { gte: since } }] }, orderBy: { createdAt: "desc" }, select: { grandTotal: true, paidAmount: true, payFirst: true } }),
    prisma.paymentGateway.count({ where: { enabled: true } }),
  ]);
  const withNews = new Set(unread.map((x) => x.estimateId).filter((id): id is number => id != null));
  const waitingOnly = quoted.filter((q) => !withNews.has(q.id)).length;
  // what the header's Pay button shows, and only if there is a way to pay it online
  const due = (e: { grandTotal: Num; paidAmount: Num }) => Math.max(0, n(e.grandTotal) - n(e.paidAmount));
  // an order still waiting for its payment needs only what the rule asks to place it (a 50% advance under Half), not the whole price
  const rules = await getSettings();
  // (under Any amount there is no set figure: the header shows the whole balance)
  const toPlace = !waiting ? 0 : rules.payRule === "ANY" ? due(waiting) : payRange(waiting, rules).min;
  const payDue = gateways > 0 ? r2(owing.reduce((a, e) => a + due(e), 0) + toPlace) : 0;
  res.json(ok({ updates: unread.length, orders: withNews.size + waitingOnly, attention: unread.length + waitingOnly, payDue }));
});

r.post("/my/notifications/read", requireAuth, async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (c) await prisma.notification.updateMany({ where: { customerId: c.id, readAt: null }, data: { readAt: new Date() } });
  res.json(ok(null));
});

/**
 * The customer accepts the price the shop sent back, and it becomes an order.
 *
 * This is the only place a customer may move their own estimate, and it moves exactly one
 * step: a quote they have been sent becomes an order. They cannot price it, cannot reopen
 * it, and cannot touch anyone else's - the estimate is looked up through their own customer
 * record, so an id belonging to somebody else simply is not found.
 */
r.post("/my/estimates/:id/accept", requireAuth, async (req, res) => {
  const id = idParam(req);
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (!c) throw bad("No estimates found for this account");
  const e = await prisma.estimate.findFirst({ where: { id, customerId: c.id } });
  if (!e) throw bad("Estimate not found");
  if (e.status === "CONFIRMED" || e.status === "IN_PRODUCTION" || e.status === "READY" || e.status === "DELIVERED" || e.status === "COMPLETED")
    return res.json(ok({ id: e.id, status: e.status }, "This is already an order"));
  if (e.status === "CANCELLED") throw bad("This request was cancelled");
  if (e.status !== "QUOTED") throw bad("The shop has not sent you a final price for this one yet");
  // Belt and braces: QUOTED should already mean priced, but the wood leaves stock here, so
  // this asks the question itself rather than trusting a status somebody else wrote.
  if (e.needsQuote) throw bad("The shop has not sent you a final price for this one yet");

  /**
   * With online payment on, saying yes is not yet an order: the shop only gets it, the wood only
   * leaves stock and the work is only handed out once it is paid in full (payments → settle).
   * Until then it waits as "Awaiting payment" on the customer's page, and Pay Now opens.
   */
  if (await onlinePaymentOn()) {
    await prisma.estimate.updateMany({ where: { id: e.id, status: "QUOTED" }, data: { payFirst: true } });
    return res.json(ok({ id: e.id, estimateNo: e.estimateNo, status: "QUOTED", payFirst: true }, `Pay now to place your order. It goes to the shop as soon as you pay${await payWords()}.`));
  }

  // No online payment: the yes is the order, exactly as if the shop had pressed Confirm
  // (claimed conditionally inside, so two taps on a slow phone cannot take the wood twice).
  const done = await prisma.$transaction((tx) => confirmByCustomer(tx, e.id));
  if (!done) return res.json(ok({ id: e.id, status: "CONFIRMED" }, "This is already an order"));
  await textConfirmation(done);
  res.json(ok({ id: e.id, estimateNo: done.estimateNo, status: "CONFIRMED" }, "Order placed. We will contact you shortly."));
});

/**
 * The customer says no to the price.
 *
 * The other half of accept, and it has to exist: a price you can only agree to is not a
 * price, it is a bill. Nothing has left stock at this point - the request simply ends, and
 * the shop sees it as cancelled rather than sitting in the list for ever waiting on
 * somebody who decided weeks ago.
 *
 * Only their own, only one that is still waiting. An order that is already being made
 * cannot be called off here; that is a conversation with the shop, not a button.
 */
r.post("/my/estimates/:id/decline", requireAuth, async (req, res) => {
  const id = idParam(req);
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  if (!c) throw bad("No estimates found for this account");
  const e = await prisma.estimate.findFirst({ where: { id, customerId: c.id } });
  if (!e) throw bad("Estimate not found");
  if (e.status === "CANCELLED") return res.json(ok({ id: e.id, status: e.status }, "This was already cancelled"));
  if (e.status !== "NEW" && e.status !== "QUOTED")
    throw bad("This is already an order. Please call the shop to change it.");
  // money has been paid (or is on its way): only the shop can cancel it and return the money
  const moneyOnIt = Number(e.paidAmount) > 0 || (await prisma.estimatePayment.count({ where: { estimateId: e.id, gatewayStatus: { in: ["PENDING", "CLAIM", "REVIEW"] } } })) > 0;
  if (moneyOnIt) throw bad("You have paid for this order, so it cannot be cancelled here. Please call the shop.");

  const done = await prisma.estimate.updateMany({ where: { id: e.id, status: { in: ["NEW", "QUOTED"] } }, data: { status: "CANCELLED" } });
  if (!done.count) return res.json(ok({ id: e.id, status: "CANCELLED" }, "This was already cancelled"));
  res.json(ok({ id: e.id, status: "CANCELLED" }, "Cancelled. Design another door whenever you like."));
});

r.get("/my/visits", requireAuth, async (req, res) => {
  const c = await prisma.customer.findUnique({ where: { userId: req.user!.id } });
  res.json(ok(c ? await prisma.bookVisitRequest.findMany({ where: { customerId: c.id }, orderBy: { createdAt: "desc" } }) : []));
});

export default r;
