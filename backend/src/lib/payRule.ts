import { n, r2 } from "./money";

/**
 * How much a customer pays online before their order reaches the shop. The shop chooses one
 * rule for everybody (Settings → Payment gateways):
 *  - FULL:    the whole price
 *  - PERCENT: an advance, payPercent of the price; the rest can be paid later
 *  - ANY:     whatever the customer chooses; any payment places the order
 *
 * The one place this is worked out. The payment box asks it what to offer, starting a payment
 * checks the amount against it, and a settled payment asks it whether the order now goes to the shop.
 */
export type PayRule = "FULL" | "PERCENT" | "ANY";
export const PAY_RULES = ["FULL", "PERCENT", "ANY"] as const;
type RuleSettings = { payRule: string; payPercent: number; payMinimum: unknown };
type Est = { grandTotal: unknown; paidAmount: unknown; payFirst: boolean };

const ruleOf = (s: RuleSettings): PayRule => (PAY_RULES as readonly string[]).includes(s.payRule) ? (s.payRule as PayRule) : "FULL";
/** The smallest payment the shop takes, in its own currency (Settings → Payment system). */
const smallest = (s: RuleSettings) => Math.max(0.01, n(s.payMinimum as never));

/** What must have been paid, in all, for the order to reach the shop. */
export function neededToPlace(e: Est, s: RuleSettings) {
  const total = n(e.grandTotal as never);
  const rule = ruleOf(s);
  if (rule === "FULL") return total;
  if (rule === "PERCENT") return r2(total * Math.min(100, Math.max(1, s.payPercent)) / 100);
  return Math.min(total, 0.01); // ANY: any payment at all
}

/** Is this amount one the rule allows? (Half and Full take set figures; Any takes anything from the smallest.) */
export function amountAllowed(r: ReturnType<typeof payRange>, amount: number) {
  if (amount > r.due + 0.005) return false;
  if (r.fixed) return r.fixed.some((v) => Math.abs(v - amount) < 0.01);
  return amount >= r.min - 0.005;
}

/** Has enough been paid for this order to reach the shop? */
export const paidEnoughToPlace = (e: Est, s: RuleSettings) => n(e.paidAmount as never) >= neededToPlace(e, s) - 0.01;

/**
 * What the customer may pay now: at least `min`, at most `due`.
 *  - FULL:    the whole balance, in one go.
 *  - PERCENT: the deposit (or more) to place the order; after that, the rest in one go.
 *  - ANY:     anything from the shop's smallest payment, every time.
 * The smallest payment belongs to ANY alone: full is full and half is half.
 */
export function payRange(e: Est, s: RuleSettings): { rule: PayRule; percent: number; minimum: number; placed: boolean; due: number; min: number; fixed: number[] | null; neededToPlace: number } {
  const rule = ruleOf(s);
  const total = n(e.grandTotal as never), paid = n(e.paidAmount as never);
  const due = r2(total - paid);
  const placed = !e.payFirst;
  let min: number;
  if (rule === "ANY") min = smallest(s);
  else if (rule === "PERCENT" && !placed) {
    const toDeposit = r2(neededToPlace(e, s) - paid);
    // the deposit is in (or on its way, waiting to be checked): what is left is the rest, in one go
    min = toDeposit > 0 ? toDeposit : due;
  } else min = due;
  min = Math.min(due, min);
  // Half: exactly the deposit, or the whole balance; never a figure the customer makes up (60%…)
  const fixed = rule === "ANY" ? null : [...new Set([min, due])];
  return { rule, percent: s.payPercent, minimum: smallest(s), placed, due, min, fixed, neededToPlace: neededToPlace(e, s) };
}
