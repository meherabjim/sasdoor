import { z } from "zod";
import { prisma } from "../config/prisma";
import { getSettings } from "../routes/settings.routes";

/**
 * The shop's own accounts a customer can send money to (bKash, Nagad, Rocket, a bank account…),
 * set in Settings → Payment System. A customer who sends money there tells us the transaction ID;
 * the money counts only once the admin has checked it in their own account and approved it.
 * Shown to customers only while "Payments received outside the website" is on.
 */
export const ACCOUNT_TYPES = ["BKASH", "NAGAD", "ROCKET", "UPAY", "BANK", "OTHER"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const zAccount = z.object({
  id: z.string().trim().min(1).max(40),
  type: z.enum(ACCOUNT_TYPES),
  /** what the customer sees as the name of it: "bKash (personal)", "City Bank" */
  title: z.string().trim().min(1, "Give the account a name").max(60),
  /** the number to send to, or the account number */
  number: z.string().trim().min(3, "Enter the number or account number").max(60),
  /** the name on the account */
  holder: z.string().trim().max(80).nullish(),
  /** branch, routing number, "Send Money, not Cash Out"… */
  details: z.string().trim().max(300).nullish(),
});
export type Account = z.infer<typeof zAccount>;

/** The saved accounts, ignoring anything malformed rather than failing a page over it. */
export function accountsOf(s: { payAccounts: unknown }): Account[] {
  const list = Array.isArray(s.payAccounts) ? s.payAccounts : [];
  return list.flatMap((a) => { const r = zAccount.safeParse(a); return r.success ? [r.data] : []; });
}

/**
 * "Admin permission" (Settings → Payment System, the manualPayments switch). On: the admin may
 * handle payments by hand: take an advance on an order they enter, add a payment on an order,
 * add money received elsewhere by invoice number, approve what customers sent to the shop's
 * accounts, and confirm a website order that has not been paid as the rule asks.
 * Off: none of that. Only the rule (full, half or any amount) works, through online payment.
 */
export const ADMIN_OFF = "Admin permission is off, so payments cannot be handled by hand. Turn it on in Settings → Payment System.";
export async function adminMayHandle(db: Parameters<typeof getSettings>[0] = prisma) {
  return (await getSettings(db)).manualPayments;
}

/** Accounts customers can send money to right now: the switch is on and at least one is set. */
export async function customerAccounts(): Promise<Account[]> {
  const s = await getSettings();
  return s.manualPayments ? accountsOf(s) : [];
}

/** The payment method an account's money is recorded as (the books know cash, bank, bKash, Nagad, other). */
export const methodFor = (t: AccountType) => (t === "BKASH" ? "BKASH" : t === "NAGAD" ? "NAGAD" : t === "BANK" ? "BANK" : "OTHER") as "BKASH" | "NAGAD" | "BANK" | "OTHER";

/**
 * Can a customer pay for their order at all? An online gateway that is on, or the shop's own
 * accounts. While they can, a website order waits for its payment before it reaches the shop.
 */
export async function paymentFirstOn() {
  if ((await prisma.paymentGateway.count({ where: { enabled: true } })) > 0) return true;
  return (await customerAccounts()).length > 0;
}
