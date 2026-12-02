"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, CheckCircle2, Coins, Percent, Plus, ShieldCheck, Trash2, Truck, Wallet, X } from "lucide-react";
import { api } from "@/lib/erp";
import { money, setShop } from "@/lib/shop";
import { Button, ErrorBox, Input, Loading, PageHeader, useAction, useLoad } from "@/components/erp/ui";

type Rule = "FULL" | "PERCENT" | "ANY";
type Saved = { payRule: Rule; payPercent: number; payMinimum: string | number; currency: string; manualPayments: boolean; payAccounts: Account[]; cashOnDelivery: boolean };

/** The three ways a shop can take payment before an order, as most online shops word them. */
const OPTIONS: { v: Rule; title: string; sub: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { v: "FULL", title: "Full payment", sub: "The customer pays the whole price up front. The order reaches you once it is paid.", icon: Wallet },
  { v: "PERCENT", title: "Half (deposit)", sub: "The customer pays a deposit, half by default, and the rest later. The deposit places the order.", icon: Percent },
  { v: "ANY", title: "Any amount", sub: "The customer chooses how much to pay now. Any payment places the order.", icon: Coins },
];

/**
 * Settings → Payment System: how much every customer pays online before their order reaches
 * the shop. One rule for everybody. The customer's payment box, their order page and the server
 * (lib/payRule.ts) all follow it, so it cannot be skipped from the browser.
 */
export default function PaymentSystemPage() {
  const { data, loading, error, reload } = useLoad<Saved>("/api/admin/settings");
  const gateways = useLoad<{ enabled: boolean }[]>("/api/admin/payment-gateways");
  const save = useAction();
  const [edit, setEdit] = useState<{ rule: Rule; percent: string; minimum: string } | null>(null);
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading || !data) return <Loading />;

  const rule = edit?.rule ?? data.payRule;
  const percent = edit?.percent ?? String(data.payPercent);
  const minimum = edit?.minimum ?? String(Number(data.payMinimum));
  const set = (p: Partial<{ rule: Rule; percent: string; minimum: string }>) => setEdit({ rule, percent, minimum, ...p });

  const pct = Math.round(Number(percent));
  const min = Number(minimum);
  const pctOk = rule !== "PERCENT" || (pct >= 1 && pct <= 99);
  const minOk = minimum.trim() !== "" && min >= 0 && min <= 1_000_000;
  const changed = !!edit && (rule !== data.payRule || pct !== data.payPercent || min !== Number(data.payMinimum));
  const onlineOn = (gateways.data ?? []).some((g) => g.enabled);

  const example = 10000;
  const deposit = pctOk ? Math.round(example * pct) / 100 : 0;

  const submit = async () => {
    const body = { payRule: rule, payPercent: pct, payMinimum: min };
    if (await save.run(() => api.put("/api/admin/settings", body), "Saved. Every customer now follows this.")) {
      setShop(body);
      setEdit(null);
      reload();
    }
  };

  return (
    <div className="max-w-6xl">
      <PageHeader title="Payment System" sub="How much a customer pays online before their order reaches you. One rule for every customer." />

      {gateways.data && !onlineOn && (
        <div className="mb-5 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          No online payment method is on yet, so this does not apply: orders reach you straight away. Turn one on in{" "}
          <Link href="/admin/settings/payment-gateways" className="font-semibold underline">Payment Gateways</Link>.
        </div>
      )}

      <section className="rounded-xl border border-[#e8e0d6] bg-white p-4 sm:p-5">
        <h2 className="font-semibold text-[#1f1712]">Before an order reaches you, the customer pays</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {OPTIONS.map(({ v, title, sub, icon: Icon }) => {
            const on = rule === v;
            return (
              <label key={v} className={`relative cursor-pointer rounded-xl border-2 p-4 transition ${on ? "border-[#8a5a1c] bg-[#faf3ea]" : "border-[#eadfd1] hover:border-[#d9be9b]"}`}>
                <input type="radio" name="payRule" className="sr-only" checked={on} onChange={() => set({ rule: v, ...(v === "PERCENT" && !pctOk ? { percent: "50" } : {}) })} />
                {on && <CheckCircle2 className="absolute right-3 top-3 h-5 w-5 text-[#8a5a1c]" aria-hidden />}
                <Icon className={`h-6 w-6 ${on ? "text-[#8a5a1c]" : "text-[#9a8b7e]"}`} />
                <span className="mt-2 block font-semibold text-[#1f1712]">{title}</span>
                <span className="mt-1 block text-xs leading-5 text-[#7a6a5d]">{sub}</span>
              </label>
            );
          })}
          {/* not a fourth rule: its own on/off button, beside them */}
          <PermissionCard on={data.manualPayments} onChanged={reload} />
          <CodCard on={data.cashOnDelivery} onChanged={reload} />
        </div>

        {rule === "PERCENT" && (
          <label className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[#4a3d33]">
            Deposit
            <span className="w-24 shrink-0"><Input type="number" min={1} max={99} value={percent} onChange={(e) => set({ percent: e.target.value })} className={pctOk ? "" : "border-red-400"} aria-label="Deposit percent" /></span>
            % of the price
            <span className="text-xs text-[#9a8b7e]">(50 is half; many shops use 30)</span>
            {!pctOk && <span className="w-full text-xs text-red-600">Enter 1 to 99. For the whole price, choose Full payment.</span>}
          </label>
        )}

        {/* only Any amount has a smallest payment: full is full, half is half */}
        {rule === "ANY" && (
          <div className="mt-4">
            <label className="flex flex-wrap items-center gap-2 text-sm text-[#4a3d33]">
              Smallest payment
              <span className="w-32 shrink-0"><Input type="number" min={0} step="0.01" value={minimum} onChange={(e) => set({ minimum: e.target.value })} className={minOk ? "" : "border-red-400"} aria-label="Smallest payment" /></span>
              {data.currency}
            </label>
            <p className="mt-1 text-xs leading-5 text-[#9a8b7e]">
              The least a customer can pay at once. Payment companies refuse very small amounts (SSLCommerz: 10 BDT; Stripe: about 0.50 USD), so keep it at or above theirs.
            </p>
          </div>
        )}

        {/* what the customer will see, worked out on an example door */}
        <div className="mt-4 rounded-lg bg-[#f7f2ec] px-4 py-3 text-sm text-[#4a3d33]">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#9a8b7e]">For a {money(example)} door</p>
          <p className="mt-1">
            {rule === "FULL" && <>The customer pays <b>{money(example)}</b>, then the order reaches you.</>}
            {rule === "PERCENT" && <>The customer pays at least <b>{pctOk ? money(deposit) : "…"}</b> to place the order, and the remaining <b>{pctOk ? money(example - deposit) : "…"}</b> later.</>}
            {rule === "ANY" && <>The customer pays any amount from <b>{minOk ? money(min) : "…"}</b> to place the order, and the rest later.</>}
          </p>
        </div>
      </section>

      <ManualPayments on={data.manualPayments} accounts={data.payAccounts ?? []} onChanged={reload} />

      {changed && (
        <div className="sticky bottom-4 mt-4 flex items-center gap-2 rounded-xl border border-[#e8e0d6] bg-white p-3 shadow-lg">
          <p className="mr-auto text-sm text-[#4a3d33]">Applies to every customer from now on.</p>
          <button type="button" onClick={() => setEdit(null)} className="rounded-lg border border-[#e0d6ca] px-3 py-1.5 text-sm text-[#4a3d33] hover:bg-[#faf7f3]">Cancel</button>
          <Button onClick={submit} disabled={save.busy || !pctOk || (rule === "ANY" && !minOk)}>{save.busy ? "Saving…" : "Save"}</Button>
        </div>
      )}

      <p className="mt-4 text-xs leading-5 text-[#9a8b7e]">
        Orders already with you stay as they are. Until a customer has paid what the rule asks, their order waits as
        &ldquo;Awaiting payment&rdquo; on their page and you do not see it; unpaid ones lapse after 24 hours.
      </p>
    </div>
  );
}

type Claim = { id: number; amount: number; method: string; reference: string | null; note: string | null; at: string; estimateNo: string; customer: string; phone: string | null; awaitingPayment: boolean; due: number };
type AccountType = "BKASH" | "NAGAD" | "ROCKET" | "UPAY" | "BANK" | "OTHER";
type Account = { id: string; type: AccountType; title: string; number: string; holder?: string | null; details?: string | null };

const ACCOUNT_TYPES: [AccountType, string][] = [["BKASH", "bKash"], ["NAGAD", "Nagad"], ["ROCKET", "Rocket"], ["UPAY", "Upay"], ["BANK", "Bank account"], ["OTHER", "Other"]];
const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * Money that does not come through a payment gateway:
 *  - the shop's own accounts, shown to customers in their payment box (bKash, Nagad, bank…);
 *  - what customers say they sent there, for the admin to check in the account and approve;
 *  - any payment the admin received, found by invoice number, phone, name or transaction ID.
 * The same rule as an online payment applies to all of it: once enough is paid, a waiting order reaches the shop.
 */
/**
 * "Admin permission": its own on/off button beside the three rules, saved the moment it is
 * flipped. On, the admin may handle payments by hand; off, only the rule works, online.
 */
function PermissionCard({ on, onChanged }: { on: boolean; onChanged: () => void }) {
  return <ToggleCard field="manualPayments" on={on} onChanged={onChanged} title="Admin permission" icon={ShieldCheck}
    onText="You can handle payments by hand: cash, bKash, bank, advances, approvals." offText="Nothing by hand. Only the rule works, through online payment." />;
}

/** "Cash on delivery": its own on/off button. On, customers may choose to pay in cash when the door arrives, or still pay online. */
function CodCard({ on, onChanged }: { on: boolean; onChanged: () => void }) {
  return <ToggleCard field="cashOnDelivery" on={on} onChanged={onChanged} title="Cash on delivery" icon={Truck}
    onText="Customers can order now and pay in cash when the door arrives, or pay online." offText="Not offered. Customers pay online as the rule asks." />;
}

/** An on/off setting shown as a card beside the rules, saved the moment it is flipped. */
function ToggleCard({ field, on, onChanged, title, icon: Icon, onText, offText }: {
  field: "manualPayments" | "cashOnDelivery"; on: boolean; onChanged: () => void; title: string;
  icon: React.ComponentType<{ className?: string }>; onText: string; offText: string;
}) {
  const toggle = useAction();
  const turn = async () => { if (await toggle.run(() => api.put("/api/admin/settings", { [field]: !on }), `${title} is ${on ? "off" : "on"}`)) onChanged(); };
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={title} disabled={toggle.busy} onClick={turn}
      className={`relative rounded-xl border-2 border-dashed p-4 text-left transition disabled:opacity-60 ${on ? "border-emerald-600 bg-emerald-50" : "border-[#d9cbb9] hover:border-[#b9a68f]"}`}>
      <span className={`absolute right-3 top-3 h-6 w-11 rounded-full transition ${on ? "bg-emerald-600" : "bg-stone-300"}`} aria-hidden>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
      </span>
      <Icon className={`h-6 w-6 ${on ? "text-emerald-700" : "text-[#9a8b7e]"}`} />
      <span className="mt-2 block pr-10 font-semibold text-[#1f1712]">{title} <span className={`ml-1 text-xs font-semibold ${on ? "text-emerald-700" : "text-[#9a8b7e]"}`}>{on ? "ON" : "OFF"}</span></span>
      <span className="mt-1 block text-xs leading-5 text-[#7a6a5d]">{on ? onText : offText}</span>
    </button>
  );
}

/**
 * What Admin permission opens up, below the rules while it is on. Nothing here while it is off.
 * The same rule as an online payment applies to all of it: once enough is paid, a waiting order reaches the shop.
 */
function ManualPayments({ on, accounts, onChanged }: { on: boolean; accounts: Account[]; onChanged: () => void }) {
  if (!on) return null;
  return (
    <section className="mt-4 rounded-xl border border-emerald-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 font-semibold text-[#1f1712]"><ShieldCheck className="h-5 w-5 text-emerald-700" />Payments by hand</h2>
      <p className="mt-0.5 text-xs leading-5 text-[#7a6a5d]">Admin permission is on. To add a payment you received (cash, bKash, bank), use <Link href="/admin/payments" className="font-semibold text-[#8a5a1c] hover:underline">Payments → + Add payment</Link>. The rule above still decides when a paid order reaches you.</p>
      <div className="mt-4 space-y-6 border-t border-[#efe8df] pt-4">
        <ClaimsToCheck />
        <Accounts saved={accounts} onSaved={onChanged} />
      </div>
    </section>
  );
}

/** What customers say they sent to the shop's accounts: the admin looks in the account, then approves or rejects. */
function ClaimsToCheck() {
  const { data, reload } = useLoad<Claim[]>("/api/admin/payments/claims");
  const act = useAction();
  const decide = async (id: number, yes: boolean) => {
    if (!yes && !window.confirm("Reject this payment? Nothing will be added, and the customer will be asked to check the transaction ID.")) return;
    if (await act.run(() => api.post(`/api/admin/payments/claims/${id}/${yes ? "approve" : "reject"}`))) reload();
  };
  const list = data ?? [];
  return (
    <div>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-[#1f1712]">
        Customers say they paid
        {list.length > 0 && <span className="rounded-full bg-[#c8963e] px-2 text-xs text-[#1f1712]">{list.length}</span>}
      </h3>
      <p className="mt-0.5 text-xs text-[#7a6a5d]">Find the transaction ID in your bKash, Nagad or bank account first. Approve only what you can see there.</p>
      {list.length === 0 ? (
        <p className="mt-2 rounded-lg bg-[#f7f2ec] px-3 py-2 text-sm text-[#7a6a5d]">Nothing to check.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {list.map((c) => (
            <li key={c.id} className="rounded-lg border border-[#eadfd1] p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold text-[#1f1712] [font-variant-numeric:tabular-nums]">{money(c.amount)} <span className="font-normal text-[#7a6a5d]">· {c.method}</span></p>
                  <p className="text-sm text-[#4a3d33]">Transaction ID <b className="font-mono">{c.reference}</b></p>
                  <p className="text-xs text-[#7a6a5d]">{c.note}</p>
                  <p className="mt-1 text-xs text-[#7a6a5d]">{c.estimateNo} · {c.customer}{c.phone ? ` · ${c.phone}` : ""} · {new Date(c.at).toLocaleString()}{c.awaitingPayment ? " · awaiting payment" : ""}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button type="button" disabled={act.busy} onClick={() => decide(c.id, false)} className="inline-flex items-center gap-1 rounded-lg border border-[#e0d6ca] px-3 py-1.5 text-sm text-[#7a3a2a] hover:bg-red-50 disabled:opacity-50"><X className="h-4 w-4" />Reject</button>
                  <button type="button" disabled={act.busy} onClick={() => decide(c.id, true)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"><Check className="h-4 w-4" />Approve</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The shop's own accounts customers can send money to. Shown in the customer's payment box. */
function Accounts({ saved, onSaved }: { saved: Account[]; onSaved: () => void }) {
  const save = useAction();
  const [list, setList] = useState<Account[] | null>(null);
  const rows = list ?? saved;
  const changed = list !== null && JSON.stringify(list) !== JSON.stringify(saved);
  const set = (i: number, p: Partial<Account>) => setList(rows.map((a, k) => (k === i ? { ...a, ...p } : a)));
  const valid = rows.every((a) => a.title.trim() && a.number.trim().length >= 3);
  const submit = async () => {
    const clean = rows.map((a) => ({ ...a, title: a.title.trim(), number: a.number.trim(), holder: a.holder?.trim() || null, details: a.details?.trim() || null }));
    if (await save.run(() => api.put("/api/admin/settings", { payAccounts: clean }), "Accounts saved")) { setList(null); onSaved(); }
  };
  return (
    <div>
      <h3 className="text-sm font-semibold text-[#1f1712]">Your accounts customers can send money to</h3>
      <p className="mt-0.5 text-xs text-[#7a6a5d]">Shown in the customer&apos;s payment box with the amount to send. Leave the list empty to not offer this.</p>
      <div className="mt-2 space-y-2">
        {rows.map((a, i) => (
          <div key={a.id} className="grid gap-2 rounded-lg border border-[#eadfd1] p-3 sm:grid-cols-[9rem_1fr_1fr_auto]">
            <select value={a.type} aria-label="Type" onChange={(e) => { const t = e.target.value as AccountType; const old = ACCOUNT_TYPES.find(([v]) => v === a.type)?.[1]; set(i, { type: t, ...(!a.title || a.title === old ? { title: ACCOUNT_TYPES.find(([v]) => v === t)?.[1] ?? "" } : {}) }); }}
              className="rounded-lg border border-[#e0d6ca] bg-white px-2 py-2 text-sm">
              {ACCOUNT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <Input value={a.title} onChange={(e) => set(i, { title: e.target.value })} placeholder="Name shown, e.g. bKash (personal)" aria-label="Name shown" maxLength={60} />
            <Input value={a.number} onChange={(e) => set(i, { number: e.target.value })} placeholder={a.type === "BANK" ? "Account number" : "Number, e.g. 017XXXXXXXX"} aria-label="Number" maxLength={60} />
            <button type="button" onClick={() => setList(rows.filter((_, k) => k !== i))} aria-label="Remove this account" className="justify-self-end rounded-md p-2 text-[#9a8b7e] hover:bg-red-50 hover:text-red-700"><Trash2 className="h-4 w-4" /></button>
            <Input value={a.holder ?? ""} onChange={(e) => set(i, { holder: e.target.value })} placeholder="Account holder's name (optional)" aria-label="Account holder" maxLength={80} className="sm:col-span-2" />
            <Input value={a.details ?? ""} onChange={(e) => set(i, { details: e.target.value })} placeholder={a.type === "BANK" ? "Bank, branch, routing number" : "Note, e.g. Send Money, not Cash Out"} aria-label="Details" maxLength={300} className="sm:col-span-2" />
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {rows.length < 12 && (
          <button type="button" onClick={() => setList([...rows, { id: newId(), type: "BKASH", title: "bKash", number: "", holder: "", details: "" }])}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#d9be9b] px-3 py-1.5 text-sm text-[#8a5a1c] hover:bg-[#faf3ea]"><Plus className="h-4 w-4" />Add an account</button>
        )}
        {changed && <>
          <Button onClick={submit} disabled={save.busy || !valid}>{save.busy ? "Saving…" : "Save accounts"}</Button>
          <button type="button" onClick={() => setList(null)} className="rounded-lg border border-[#e0d6ca] px-3 py-1.5 text-sm text-[#4a3d33] hover:bg-[#faf7f3]">Cancel</button>
          {!valid && <span className="text-xs text-red-600">Every account needs a name and a number.</span>}
        </>}
      </div>
    </div>
  );
}
