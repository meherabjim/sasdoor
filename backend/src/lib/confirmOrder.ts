import type { Tx } from "../config/prisma";
import { prisma } from "../config/prisma";
import { consumeForEstimate } from "./stockService";
import { assignWork } from "./assignWork";
import { MSG, notify, sendSms } from "./notify";
import { n } from "./money";
import { paidEnoughToPlace } from "./payRule";
import { getSettings } from "../routes/settings.routes";
import { paymentFirstOn } from "./payAccounts";

/**
 * A customer's accepted price becoming an order: the wood leaves stock, the work is handed out,
 * the customer is told. The one place this happens for a customer, whether they accepted with
 * no online payment on (straight away) or paid for it in full (from the payment).
 *
 * Claimed with a conditional update so two taps, or a payment and a reload, can never take the
 * wood twice: whoever actually flips QUOTED to CONFIRMED does the rest; anyone else gets null.
 * Returns the notification to text once the transaction has committed.
 */
export async function confirmByCustomer(tx: Tx, estimateId: number): Promise<{ noteId: number; estimateNo: string; customerId: number } | null> {
  const claimed = await tx.estimate.updateMany({
    where: { id: estimateId, status: "QUOTED", needsQuote: false },
    // adminSeenAt cleared: as an order it is news to the shop, "New" on their Orders link until opened
    data: { status: "CONFIRMED", confirmedAt: new Date(), confirmedBy: "CUSTOMER", adminSeenAt: null, payFirst: false },
  });
  if (!claimed.count) return null;
  const e = await tx.estimate.findUniqueOrThrow({ where: { id: estimateId } });
  await consumeForEstimate(tx, e.id, e.woodStockId, n(e.totalCft));
  await assignWork(tx, e.id);
  const noteId = await notify(tx, e.customerId, e.id, MSG.confirmed(e.estimateNo));
  return { noteId, estimateNo: e.estimateNo, customerId: e.customerId };
}

/** The text message for a confirmation, after the transaction is done (never throws). */
export async function textConfirmation(r: { noteId: number; estimateNo: string; customerId: number } | null) {
  if (!r) return;
  const c = await prisma.customer.findUnique({ where: { id: r.customerId }, select: { phone: true } });
  await sendSms(prisma, r.noteId, c?.phone, MSG.confirmed(r.estimateNo).bodyBn);
}

/**
 * Money has just landed on an order, in the same transaction as the money. If the order is still
 * waiting for its payment and now has what the shop's rule asks (Settings → Payment System), it
 * goes to the shop. Online payments and money the admin records (cash, bank, bKash…) both come
 * through here, so one rule holds however the customer paid.
 *
 * A gallery door (NEW) simply appears on the shop's Orders. A price the customer accepted
 * (QUOTED) is returned, to be made an order with confirmPaidQuote once the money is committed.
 */
export async function reachShopIfPaid(tx: Tx, est: { id: number; source: string; status: string; payFirst: boolean; grandTotal: unknown; paidAmount: unknown }): Promise<number> {
  if (!est.payFirst) return 0;
  const s = await getSettings(tx);
  // the shop's own order: with Admin permission on, any money makes it an order; off, the rule decides
  const enough = est.source === "ADMIN" && s.manualPayments ? n(est.paidAmount as never) > 0 : paidEnoughToPlace(est, s);
  if (!enough) return 0;
  // QUOTED, or the shop's own order: made an order once the money is committed
  if (est.status === "QUOTED" || est.source === "ADMIN") return est.id;
  await tx.estimate.update({ where: { id: est.id }, data: { payFirst: false, adminSeenAt: null } });
  return 0;
}

/**
 * A paid-for accepted price becomes the order: wood out of stock, work handed out, customer told.
 * If that cannot happen (not enough wood), the paid request stays in the shop's Customer Requests
 * for them to confirm by hand; the money is never lost, it was committed before this.
 */
export async function confirmPaidQuote(id: number) {
  if (!id) return;
  const e = await prisma.estimate.findUnique({ where: { id }, select: { source: true, status: true } });
  const shopOrder = e?.source === "ADMIN" && e.status === "NEW";
  try {
    await textConfirmation(await prisma.$transaction((tx) => (shopOrder ? confirmShopOrder(tx, id) : confirmByCustomer(tx, id))));
  } catch (err) {
    console.error(`[payment] estimate ${id} is paid but could not be confirmed:`, err);
    // the shop's own order stays listed as waiting, so it can be confirmed once there is wood
    if (!shopOrder) await prisma.estimate.update({ where: { id }, data: { payFirst: false, adminSeenAt: null } }).catch(() => {});
  }
}

/** An order the shop entered itself, now paid: the wood leaves stock and the work is handed out. Claimed once, like confirmByCustomer. */
async function confirmShopOrder(tx: Tx, estimateId: number) {
  const claimed = await tx.estimate.updateMany({
    where: { id: estimateId, status: "NEW", needsQuote: false },
    data: { status: "CONFIRMED", confirmedAt: new Date(), confirmedBy: "SHOP", payFirst: false },
  });
  if (!claimed.count) return null;
  const e = await tx.estimate.findUniqueOrThrow({ where: { id: estimateId } });
  await consumeForEstimate(tx, e.id, e.woodStockId, n(e.totalCft));
  await assignWork(tx, e.id);
  const noteId = await notify(tx, e.customerId, e.id, MSG.confirmed(e.estimateNo));
  return { noteId, estimateNo: e.estimateNo, customerId: e.customerId };
}

/** How long an order may wait for its payment before it lapses. */
export const PAY_WINDOW_MS = 24 * 60 * 60_000;

/**
 * An order nobody paid for is not an order. A gallery door left unpaid for a day is cancelled
 * (it never took wood or work), and a price the customer said yes to but did not pay for goes
 * back to being a price they can still accept. Without this every abandoned checkout stayed
 * "Awaiting payment" for ever and the header's Pay button added them all up.
 */
export async function expireUnpaid() {
  const before = new Date(Date.now() - PAY_WINDOW_MS);
  // a checkout opened in the last two hours may still be paid: the order waits for it
  const open = { none: { gatewayStatus: "PENDING", createdAt: { gt: new Date(Date.now() - 2 * 60 * 60_000) } } } as const;
  const lapsed = await prisma.estimate.updateMany({
    // a gallery door: counted from when it was ordered
    // (not while a payment the customer sent to the shop's account is waiting to be checked)
    where: { payFirst: true, source: "WEBSITE", status: "NEW", paidAmount: 0, createdAt: { lt: before }, payments: { none: { gatewayStatus: "CLAIM" } }, AND: [{ payments: open }] },
    data: { status: "CANCELLED", payFirst: false },
  });
  const back = await prisma.estimate.updateMany({
    // an accepted price: counted from the yes (the request itself may be weeks old)
    where: { payFirst: true, status: "QUOTED", paidAmount: 0, updatedAt: { lt: before }, payments: { none: { gatewayStatus: "CLAIM" } }, AND: [{ payments: open }] },
    data: { payFirst: false },
  });
  if (lapsed.count || back.count) console.log(`[orders] unpaid for 24h: ${lapsed.count} cancelled, ${back.count} back to a price to accept`);
}

/** A customer can pay (online, or to the shop's own accounts): their order reaches the shop only once it is paid as the rule asks. */
export const onlinePaymentOn = paymentFirstOn;
