"use client";

import { useEffect, useRef, useState } from "react";
import { useLanguage } from "@/context/LanguageContext";
import { apiRequest } from "@/lib/api";
import { countryLabel, PAY_COUNTRIES } from "@/lib/payCountries";
import { money, shopNow, shopName } from "@/lib/shop";

type Gateway = { id: string; displayName: string; currency: string; bdtPerUnit: string | number; worldwide: boolean };
type Started =
  | { type: "popup" | "redirect"; url: string; epId?: number }
  | { type: "razorpay"; orderId: string; amount: number; currency: string; keyId: string; epId: number };
type Outcome = "success" | "failed" | "review" | "pending" | "cancelled" | "error";
/** One of the shop's own accounts the customer can send money to (bKash, Nagad, bank…). */
type Account = { id: string; type: string; title: string; number: string; holder?: string | null; details?: string | null };
/** fixed: the only amounts allowed (Full, Half: the advance or the whole); null under Any amount. */
type Limits = { placed: boolean; due: number; min: number; fixed?: number[] | null };
/** What the shop's rule lets the customer pay now, from the server. sendRange counts money already sent to an account and not yet checked. */
type Range = Limits & { rule: "FULL" | "PERCENT" | "ANY"; percent: number; claimed?: number; accounts?: Account[]; sendRange?: Limits; cod?: boolean };
type RazorpayCtor = new (o: Record<string, unknown>) => { open(): void; on(ev: string, cb: () => void): void };

/** Messages from the payment popup come from the API's return page. Anything else is ignored. */
const API_ORIGIN = new URL(process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000").origin;
const tk = (v: number) => money(v);

/** What each gateway takes, in the customer's words. */
const WHAT: Record<string, [string, string]> = {
  shurjopay: ["bKash · Nagad · Rocket · Card · Bank", "বিকাশ · নগদ · রকেট · কার্ড · ব্যাংক"],
  aamarpay: ["bKash · Nagad · Rocket · Card · Bank", "বিকাশ · নগদ · রকেট · কার্ড · ব্যাংক"],
  sslcommerz: ["bKash · Nagad · Rocket · Upay · Card · Bank", "বিকাশ · নগদ · রকেট · উপায় · কার্ড · ব্যাংক"],
  paypal: ["PayPal account or card", "পেপ্যাল অ্যাকাউন্ট বা কার্ড"],
  razorpay: ["UPI · Card · Wallet", "ইউপিআই · কার্ড · ওয়ালেট"],
  stripe: ["Card · Apple Pay · Google Pay", "কার্ড · অ্যাপল পে · গুগল পে"],
};

function loadRazorpay(): Promise<boolean> {
  return new Promise((resolve) => {
    if ((window as unknown as { Razorpay?: unknown }).Razorpay) return resolve(true);
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

/** A small window in the middle of the customer's screen. Opened straight from the click, or the browser blocks it. */
function openPopup(): Window | null {
  const w = 440, h = 660;
  const left = Math.max(0, window.screenX + (window.outerWidth - w) / 2), top = Math.max(0, window.screenY + (window.outerHeight - h) / 2);
  const win = window.open("", "sasdoor-pay", `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`);
  if (!win) return null;
  // The same named window may still be open on the gateway's own page from an earlier try. That page
  // belongs to another site, so we may not write into it, only send it somewhere new (done by the caller).
  try {
    win.document.write('<p style="font:15px system-ui;text-align:center;margin-top:60px;color:#6d5442">Opening the payment page…</p>');
  } catch { /* still on the gateway's page: fine, the new address replaces it */ }
  win.focus();
  return win;
}

/**
 * Pay an order online. Used from the customer's account, the header's Pay button, and
 * straight after placing an order.
 *
 * ShurjoPay opens in a small window over the site (inside the page the browser will not let
 * it come back to the shop, and bKash's own screen will not open there). While it is open
 * this box asks the server every few seconds how the payment stands, and the server asks
 * ShurjoPay, so a customer who pays and closes the window early is still caught as paid.
 * Nothing the browser says changes what is charged or what is counted.
 */
export function PayNowModal({ estimateId, estimateNo, due, onClose, onPaid, admin = false }: {
  estimateId: number; estimateNo: string; due: number; onClose: () => void; onPaid?: () => void;
  /** Opened by the shop on its own order page: the admin's payment routes (any amount with Admin permission on, the rule with it off). */
  admin?: boolean;
}) {
  const base = admin ? "/api/admin/payment-gateways/pay" : "/api/public/payment";
  const { language } = useLanguage();
  const L = (e: string, b: string) => (language === "en" ? e : b);
  const [country, setCountry] = useState(() => { try { return localStorage.getItem("payCountry") || "BD"; } catch { return "BD"; } });
  const [list, setList] = useState<Gateway[] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  /** The payment currently open in the popup. */
  const [waiting, setWaiting] = useState<{ epId: number; url: string } | null>(null);
  /** The window looks closed but the payment is still open: ask the customer, never decide for them. */
  const [gone, setGone] = useState(false);
  const win = useRef<Window | null>(null);
  /** Bumped to ask for the list again (a gateway stopped answering, so the server dropped it). */
  const [refresh, setRefresh] = useState(0);
  /** What the shop's rule lets the customer pay now (full price, an advance, or any amount), from the server. */
  const [range, setRange] = useState<Range | null>(null);
  /** The shop's rule has been asked for (answered or failed). Until then nothing can be paid: the amount is not known yet. */
  const [ruleKnown, setRuleKnown] = useState(false);
  const [amount, setAmount] = useState("");
  /** Sending to the shop's account: the transaction ID and the number it came from. */
  const [proof, setProof] = useState({ ref: "", sender: "" });
  /** Sent to an account and told the shop: it is waiting for them to check. */
  const [sent, setSent] = useState(false);
  /** Chose cash on delivery: the order is with the shop, to be paid in cash at the door. */
  const [codDone, setCodDone] = useState(false);

  useEffect(() => {
    let live = true;
    apiRequest<{ data: Range }>(`${base}/options/${estimateId}`)
      .then((r) => { if (!live) return; setRange(r.data); setAmount(String(r.data.rule === "PERCENT" && !r.data.placed ? r.data.min : r.data.due)); setRuleKnown(true); })
      // could not ask: the whole amount, which every rule accepts
      .catch(() => { if (live) { setRange(null); setRuleKnown(true); } });
    return () => { live = false; };
  }, [estimateId, base]);

  useEffect(() => {
    let live = true;
    apiRequest<{ data: Gateway[] }>(`/api/public/payment/gateways?country=${encodeURIComponent(country)}`)
      .then((r) => { if (live) { setList(r.data); setPick(r.data[0]?.id ?? ""); } })
      .catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [country, refresh]);

  const outcomeText = (o: Outcome) =>
    o === "cancelled" ? L("The payment was cancelled. Nothing was charged.", "পেমেন্ট বাতিল হয়েছে। কিছু কাটা হয়নি।")
    : o === "review" ? L("Your payment went through but the amount needs a check. The shop will confirm it with you.", "পেমেন্ট হয়েছে, তবে অঙ্কটা মিলিয়ে দেখতে হবে। দোকান আপনাকে জানাবে।")
    : L("The payment did not go through. Nothing was added to your order. Please try again.", "পেমেন্ট হয়নি। অর্ডারে কিছু যোগ হয়নি। আবার চেষ্টা করুন।");

  const finish = (o: Outcome) => {
    try { win.current?.close(); } catch { /* already closed */ }
    win.current = null;
    setWaiting(null); setGone(false);
    if (o === "success") { setDone(true); onPaid?.(); } else setErr(outcomeText(o));
  };

  // Follow the payment while the popup is open: the popup's own message, a check every few
  // seconds, and one last check (that also drops an unfinished attempt) when it is closed.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const check = async (abandon = false) => {
      try {
        const r = abandon
          ? await apiRequest<{ data: { outcome: Outcome } }>(`${base}/status/${waiting.epId}/abandon`, { method: "POST" })
          : await apiRequest<{ data: { outcome: Outcome } }>(`${base}/status/${waiting.epId}`);
        if (!stop && r.data.outcome !== "pending") { stop = true; finish(r.data.outcome); }
      } catch { /* a missed check is retried on the next tick */ }
    };
    const onMsg = (ev: MessageEvent) => { if (ev.origin === API_ORIGIN && (ev.data as { sasPayment?: string })?.sasPayment) check(); };
    window.addEventListener("message", onMsg);
    // A window that reads as closed may still be paying (some browsers report that once it has
    // left our site), so it is only ever a reason to check, and after a while to ask.
    let closedTicks = 0;
    const tick = window.setInterval(() => {
      if (stop) return;
      if (win.current?.closed) { closedTicks += 1; if (closedTicks >= 4) setGone(true); }
      check();
    }, 4000);
    return () => { stop = true; window.clearInterval(tick); window.removeEventListener("message", onMsg); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const accounts = range?.accounts ?? [];
  // with no online gateway for this country, the shop's first account is the way to pay
  const cod = !!range?.cod;
  const current = pick || (list && list.length === 0 ? (accounts[0] ? `acct:${accounts[0].id}` : cod ? "cod" : "") : "");
  const isCod = current === "cod";
  const account = current.startsWith("acct:") ? accounts.find((a) => `acct:${a.id}` === current) : undefined;
  const chosen = account ? undefined : list?.find((g) => g.id === current);
  /** Picking a way to pay also resets the amount to what suits it (money already sent and not checked is left out). */
  const choose = (id: string) => {
    setPick(id); setErr("");
    const lim = id.startsWith("acct:") ? range?.sendRange : range;
    if (range && lim) setAmount(String(range.rule === "PERCENT" && !lim.placed ? lim.min : lim.due));
  };
  // the limits for the way chosen: sending to an account counts what was already sent
  const active: (Range & Limits) | null = range ? (account && range.sendRange ? { ...range, ...range.sendRange } : range) : null;
  // what the customer chose, within what the shop allows; the server checks it again
  const maxPay = active?.due ?? due;
  const minPay = active?.min ?? maxPay;
  const typed = Math.round((Number(amount) || 0) * 100) / 100;
  const taka = range ? typed : Math.round(due * 100) / 100;
  const amountOk = isCod || !range || (active?.fixed
    ? active.fixed.some((v) => Math.abs(v - typed) < 0.01)
    : typed >= minPay - 0.005 && typed <= maxPay + 0.005);
  const foreign = chosen && chosen.currency !== shopNow().currency ? (taka / (Number(chosen.bdtPerUnit) || 1)).toFixed(2) : null;

  /** Sent to the shop's account: tell the shop the transaction ID. Nothing counts until they have checked it. */
  const sendProof = async () => {
    if (!account) return;
    if (!amountOk) return setErr(L(`Enter an amount from ${tk(minPay)} to ${tk(maxPay)}.`, `${tk(minPay)} থেকে ${tk(maxPay)}-এর মধ্যে অঙ্ক লিখুন।`));
    if (proof.ref.trim().length < 4) return setErr(L("Enter the transaction ID from your payment message.", "পেমেন্টের মেসেজে পাওয়া Transaction ID লিখুন।"));
    setErr(""); setBusy(true);
    try {
      await apiRequest("/api/public/payment/claim", { method: "POST", body: JSON.stringify({ estimateId, accountId: account.id, amount: taka, reference: proof.ref.trim(), sender: proof.sender.trim() || null }) });
      setSent(true); onPaid?.();
    } catch (e) { setErr(e instanceof Error ? e.message : "Error"); } finally { setBusy(false); }
  };

  /** Cash on delivery: the order goes to the shop now, unpaid; the cash is taken at the door. */
  const placeCod = async () => {
    setErr(""); setBusy(true);
    try {
      await apiRequest("/api/public/payment/cod", { method: "POST", body: JSON.stringify({ estimateId }) });
      setCodDone(true); onPaid?.();
    } catch (e) { setErr(e instanceof Error ? e.message : "Error"); } finally { setBusy(false); }
  };

  const pay = async () => {
    if (!ruleKnown) return;
    if (isCod) return placeCod();
    if (account) return sendProof();
    if (!chosen) return setErr(L("Choose how you want to pay.", "কীভাবে পে করবেন বেছে নিন।"));
    if (!amountOk) return setErr(L(`Enter an amount from ${tk(minPay)} to ${tk(maxPay)}.`, `${tk(minPay)} থেকে ${tk(maxPay)}-এর মধ্যে অঙ্ক লিখুন।`));
    setErr(""); setBusy(true);
    const popup = ["shurjopay", "aamarpay", "sslcommerz", "stripe"].includes(chosen.id) ? openPopup() : null;
    try {
      const { data: s } = await apiRequest<{ data: Started }>(`${base}/initiate`, {
        method: "POST", body: JSON.stringify({ estimateId, gateway: chosen.id, country, popup: !!popup, amount: taka }),
      });
      if (s.type === "popup" && popup && s.epId) {
        popup.location.href = s.url;
        win.current = popup;
        setWaiting({ epId: s.epId, url: s.url });
        return;
      }
      popup?.close();
      if (s.type !== "razorpay") { window.location.href = s.url; return; }
      if (!(await loadRazorpay())) throw new Error(L("The payment window could not load. Check your internet.", "পেমেন্ট উইন্ডো লোড হয়নি। ইন্টারনেট দেখুন।"));
      const Razorpay = (window as unknown as { Razorpay: RazorpayCtor }).Razorpay;
      const box = new Razorpay({
        key: s.keyId, amount: s.amount, currency: s.currency, order_id: s.orderId, name: shopName(), description: estimateNo,
        theme: { color: "#9b5528" },
        handler: async (r: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
          try {
            await apiRequest("/api/public/payment/verify/razorpay", { method: "POST", body: JSON.stringify({
              epId: s.epId, razorpayOrderId: r.razorpay_order_id, razorpayPaymentId: r.razorpay_payment_id, razorpaySignature: r.razorpay_signature,
            }) });
            setDone(true); onPaid?.();
          } catch { setErr(L("We could not confirm the payment. If money was taken, contact the shop with your order number.", "পেমেন্ট নিশ্চিত করা যায়নি। টাকা কেটে থাকলে অর্ডার নম্বর দিয়ে দোকানে জানান।")); }
        },
      });
      box.on("payment.failed", () => setErr(L("The payment did not go through.", "পেমেন্ট হয়নি।")));
      box.open();
    } catch (e) {
      popup?.close();
      const msg = e instanceof Error ? e.message : "Error";
      setErr(msg);
      // the server stops offering a gateway that is not answering: show the list without it
      if (/not answering/i.test(msg)) setRefresh((n) => n + 1);
    } finally { setBusy(false); }
  };

  const reopen = () => {
    if (!waiting) return;
    setGone(false);
    if (win.current && !win.current.closed) { win.current.focus(); return; }
    const w = openPopup();
    if (w) { w.location.href = waiting.url; win.current = w; } else window.location.href = waiting.url;
  };

  return (
    <div className="fixed inset-0 z-[90] flex overflow-y-auto bg-black/55 p-4" role="dialog" aria-modal="true" aria-label={L("Pay online", "অনলাইনে পে করুন")}>
      <div className="m-auto w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* What is being paid for, always on top */}
        <div className="flex items-start justify-between gap-3 bg-[#46281b] px-5 py-4 text-white">
          <div>
            <p className="text-xs uppercase tracking-wider text-white/60">{L("Pay for your door", "আপনার দরজার পেমেন্ট")} · {estimateNo}</p>
            <p className="mt-1 text-2xl font-semibold [font-variant-numeric:tabular-nums]">{tk(due)} <span className="text-sm font-normal text-white/70">{L("due", "বাকি")}</span></p>
          </div>
          {!waiting && <button type="button" onClick={onClose} aria-label={L("Close", "বন্ধ করুন")} className="rounded-md px-2 text-2xl leading-none text-white/70 hover:bg-white/10 hover:text-white">×</button>}
        </div>

        <div className="p-5">
          {codDone ? (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-emerald-100 text-3xl text-emerald-700">✓</div>
              <p className="mt-3 text-lg font-semibold text-emerald-800">{L("Order placed", "অর্ডার হয়ে গেছে")}</p>
              <p className="mt-1 text-sm text-[#6d5442]">{L(`${estimateNo} is with the shop. Please pay ${tk(due)} in cash when your door is delivered.`, `${estimateNo} এখন দোকানে। দরজা ডেলিভারির সময় ${tk(due)} ক্যাশ দিন।`)}</p>
              <button type="button" onClick={onClose} className="mt-5 w-full rounded-lg bg-[#9b5528] py-2.5 font-semibold text-white hover:bg-[#82461f]">{L("See my orders", "আমার অর্ডার দেখুন")}</button>
            </div>
          ) : sent ? (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-amber-100 text-3xl text-amber-700">✓</div>
              <p className="mt-3 text-lg font-semibold text-[#3b2417]">{L("Thank you, we will check it", "ধন্যবাদ, আমরা দেখে নিচ্ছি")}</p>
              <p className="mt-1 text-sm text-[#6d5442]">{L(`The shop will find ${tk(taka)} in their account and confirm it. You will get a message, and ${estimateNo} will show it as paid.`, `দোকান তাদের অ্যাকাউন্টে ${tk(taka)} দেখে কনফার্ম করবে। আপনি মেসেজ পাবেন, আর ${estimateNo}-এ পেমেন্টটা দেখাবে।`)}</p>
              <button type="button" onClick={onClose} className="mt-5 w-full rounded-lg bg-[#9b5528] py-2.5 font-semibold text-white hover:bg-[#82461f]">{L("See my orders", "আমার অর্ডার দেখুন")}</button>
            </div>
          ) : done ? (
            <div className="py-4 text-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-emerald-100 text-3xl text-emerald-700">✓</div>
              <p className="mt-3 text-lg font-semibold text-emerald-800">{L("Payment received", "পেমেন্ট পেয়েছি")}</p>
              <p className="mt-1 text-sm text-[#6d5442]">{L(`Thank you. It has been added to ${estimateNo}, and your order is with the shop.`, `ধন্যবাদ। ${estimateNo}-এ যোগ হয়েছে, অর্ডারটা এখন দোকানে।`)}</p>
              <button type="button" onClick={onClose} className="mt-5 w-full rounded-lg bg-[#9b5528] py-2.5 font-semibold text-white hover:bg-[#82461f]">{L("See my orders", "আমার অর্ডার দেখুন")}</button>
            </div>
          ) : waiting ? (
            <div className="py-2 text-center">
              <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-[#eadfd1] border-t-[#9b5528]" aria-hidden />
              <p className="mt-4 font-semibold text-[#3b2417]">{gone ? L("Did you finish paying?", "পেমেন্ট কি শেষ করেছেন?") : L(`Complete the payment in the ${chosen?.displayName ?? ""} window`, `${chosen?.displayName ?? ""} উইন্ডোতে পেমেন্টটা শেষ করুন`)}</p>
              <p className="mt-1 text-sm text-[#6d5442]">{chosen?.id === "shurjopay" ? L(`${tk(taka)} · bKash and Nagad are under mBANKING. This box updates by itself when you finish.`, `${tk(taka)} · বিকাশ, নগদ পাবেন mBANKING-এ। শেষ করলে এই বক্স নিজেই আপডেট হবে।`) : L(`${tk(taka)} · This box updates by itself when you finish.`, `${tk(taka)} · শেষ করলে এই বক্স নিজেই আপডেট হবে।`)}</p>
              <div className="mt-5 grid gap-2">
                <button type="button" onClick={reopen} className="rounded-lg bg-[#9b5528] py-2.5 font-semibold text-white hover:bg-[#82461f]">{gone ? L("Open the payment window again", "পেমেন্ট উইন্ডো আবার খুলুন") : L("Show the payment window", "পেমেন্ট উইন্ডো দেখান")}</button>
                <button type="button" onClick={async () => {
                  try { win.current?.close(); } catch { /* gone */ }
                  const r = await apiRequest<{ data: { outcome: Outcome } }>(`${base}/status/${waiting.epId}/abandon`, { method: "POST" }).catch(() => null);
                  finish(r?.data.outcome ?? "cancelled");
                }} className="rounded-lg border border-[#d9be9b] py-2.5 font-semibold text-[#8a6f5a] hover:bg-[#faf3ea]">{L("Cancel this payment", "এই পেমেন্ট বাতিল করুন")}</button>
              </div>
              {/* the gateway's page sometimes stays white when its server is slow: load it again in the same window */}
              <button type="button" onClick={() => {
                if (win.current && !win.current.closed) { win.current.location.href = waiting.url; win.current.focus(); } else reopen();
              }} className="mt-3 text-sm text-[#8a6f5a] underline underline-offset-2 hover:text-[#5e4535]">
                {L("Payment window blank? Load it again", "পেমেন্ট উইন্ডো সাদা? আবার লোড করুন")}
              </button>
            </div>
          ) : (
            <>
              <label className="block text-sm font-medium text-[#4a3d33]">{L("Paying from", "কোন দেশ থেকে")}
                <select value={country} onChange={(e) => { setCountry(e.target.value); setList(null); try { localStorage.setItem("payCountry", e.target.value); } catch { /* private window */ } }}
                  className="mt-1 w-full rounded-lg border border-[#d9be9b] bg-white px-3 py-2">
                  {PAY_COUNTRIES.map(([c]) => <option key={c} value={c}>{countryLabel(c)}</option>)}
                </select>
              </label>

              {!!range?.claimed && (
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{L(`${tk(range.claimed)} you sent to the shop's account is waiting for them to check.`, `দোকানের অ্যাকাউন্টে পাঠানো ${tk(range.claimed)} তারা দেখে কনফার্ম করার অপেক্ষায়।`)}</p>
              )}

              <p className="mt-4 text-sm font-medium text-[#4a3d33]">{L("Pay with", "যেভাবে পে করবেন")}</p>
              {list === null ? <p className="mt-2 text-sm text-[#8a6f5a]">{L("Loading...", "লোড হচ্ছে...")}</p> : list.length === 0 && accounts.length === 0 && !cod ? (
                <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{L("No online payment is set up for this country. Please call or message the shop to pay.", "এই দেশের জন্য অনলাইন পেমেন্ট চালু নেই। পে করতে দোকানে ফোন বা মেসেজ করুন।")}</p>
              ) : (
                <div className="mt-2 grid gap-2">
                  {list.map((g) => (
                    <label key={g.id} className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-3 transition ${current === g.id ? "border-[#9b5528] bg-[#faf3ea]" : "border-[#eadfd1] hover:border-[#d9be9b]"}`}>
                      <input type="radio" name="gw" className="accent-[#9b5528]" checked={current === g.id} onChange={() => choose(g.id)} />
                      <span className="min-w-0">
                        <span className="block font-semibold text-[#3b2417]">{g.displayName}</span>
                        <span className="block text-xs text-[#8a6f5a]">{WHAT[g.id] ? L(...WHAT[g.id]) : ""}{g.currency !== shopNow().currency ? ` · ${g.currency}` : ""}</span>
                      </span>
                    </label>
                  ))}
                  {accounts.map((a) => (
                    <label key={a.id} className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-3 transition ${current === `acct:${a.id}` ? "border-[#9b5528] bg-[#faf3ea]" : "border-[#eadfd1] hover:border-[#d9be9b]"}`}>
                      <input type="radio" name="gw" className="accent-[#9b5528]" checked={current === `acct:${a.id}`} onChange={() => choose(`acct:${a.id}`)} />
                      <span className="min-w-0">
                        <span className="block font-semibold text-[#3b2417]">{a.title}</span>
                        <span className="block text-xs text-[#8a6f5a]">{L("Send to our account, then enter the transaction ID", "আমাদের অ্যাকাউন্টে পাঠিয়ে Transaction ID দিন")}</span>
                      </span>
                    </label>
                  ))}
                  {cod && (
                    <label className={`flex cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-3 transition ${isCod ? "border-[#9b5528] bg-[#faf3ea]" : "border-[#eadfd1] hover:border-[#d9be9b]"}`}>
                      <input type="radio" name="gw" className="accent-[#9b5528]" checked={isCod} onChange={() => { setPick("cod"); setErr(""); }} />
                      <span className="min-w-0">
                        <span className="block font-semibold text-[#3b2417]">{L("Cash on delivery", "ক্যাশ অন ডেলিভারি")}</span>
                        <span className="block text-xs text-[#8a6f5a]">{L("Order now, pay in cash when your door arrives", "এখন অর্ডার করুন, দরজা আসলে ক্যাশ দিন")}</span>
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* how much now: only when the shop's rule leaves a choice */}
              {!isCod && active && active.min < active.due && (
                <div className="mt-4">
                  <p className="text-sm font-medium text-[#4a3d33]">{account ? L("How much are you sending", "কত পাঠাচ্ছেন") : L("How much to pay now", "এখন কত পে করবেন")}</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {([
                      [active.min, !active.placed && active.rule === "PERCENT" ? L(`Advance ${active.percent}%`, `অগ্রিম ${active.percent}%`) : L("Smallest", "সর্বনিম্ন")],
                      [active.due, L("Full amount", "পুরো টাকা")],
                    ] as const).map(([v, label]) => (
                      <button key={label} type="button" onClick={() => setAmount(String(v))}
                        className={`rounded-xl border-2 px-3 py-2 text-left transition ${typed === v ? "border-[#9b5528] bg-[#faf3ea]" : "border-[#eadfd1] hover:border-[#d9be9b]"}`}>
                        <span className="block text-xs text-[#8a6f5a]">{label}</span>
                        <span className="block font-semibold text-[#3b2417] [font-variant-numeric:tabular-nums]">{tk(v)}</span>
                      </button>
                    ))}
                  </div>
                  {/* Any amount: type your own. Half: the advance or the whole, nothing in between */}
                  {!active.fixed && (
                    <label className="mt-2 block text-xs text-[#8a6f5a]">{L("Or type your amount", "অথবা নিজের অঙ্ক লিখুন")}
                      <input type="number" inputMode="decimal" min={minPay} max={maxPay} step="1" value={amount} onChange={(e) => setAmount(e.target.value)}
                        className={`mt-1 w-full rounded-lg border bg-white px-3 py-2 text-base text-[#3b2417] ${amountOk ? "border-[#d9be9b]" : "border-red-400"}`} />
                    </label>
                  )}
                  <p className="mt-1 text-xs text-[#8a6f5a]">
                    {active.fixed
                      ? L(`Pay the ${active.percent}% advance now and the rest later, or pay it all.`, `এখন ${active.percent}% অগ্রিম দিন, বাকিটা পরে; অথবা পুরোটা দিন।`)
                      : !active.placed
                      ? L(`At least ${tk(minPay)} now places your order. The rest can be paid later.`, `এখন অন্তত ${tk(minPay)} দিলে অর্ডার দোকানে যাবে। বাকিটা পরে দিলেও চলবে।`)
                      : L(`Anything from ${tk(minPay)} to ${tk(maxPay)}.`, `${tk(minPay)} থেকে ${tk(maxPay)} পর্যন্ত যেকোনো অঙ্ক।`)}
                  </p>
                </div>
              )}

              {!isCod && foreign && <p className="mt-2 text-xs text-[#8a6f5a]">{L(`You will be charged ${foreign} ${chosen!.currency} for ${tk(taka)}.`, `${tk(taka)}-এর জন্য আপনার কাছ থেকে ${foreign} ${chosen!.currency} কাটা হবে।`)}</p>}

              {/* the shop's own account: where to send, then the transaction ID */}
              {account && (
                <div className="mt-4 rounded-xl border border-[#eadfd1] bg-[#fcf8f3] p-4 text-sm">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#8a6f5a]">{L(`1. Send ${tk(taka || 0)} to`, `১. ${tk(taka || 0)} পাঠান`)}</p>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <p className="font-mono text-lg font-semibold text-[#3b2417]">{account.number}</p>
                    <button type="button" onClick={() => { navigator.clipboard?.writeText(account.number).catch(() => {}); }} className="rounded-md border border-[#d9be9b] px-2 py-1 text-xs font-semibold text-[#8a5a1c] hover:bg-white">{L("Copy", "কপি")}</button>
                  </div>
                  <p className="text-[#6d5442]">{account.title}{account.holder ? ` · ${account.holder}` : ""}</p>
                  {account.details && <p className="mt-1 text-xs text-[#8a6f5a]">{account.details}</p>}
                  <p className="mt-3 text-xs font-semibold uppercase tracking-wider text-[#8a6f5a]">{L("2. Tell us", "২. আমাদের জানান")}</p>
                  <div className="mt-1 grid gap-2 sm:grid-cols-2">
                    <input value={proof.ref} onChange={(e) => setProof({ ...proof, ref: e.target.value })} maxLength={60} autoComplete="off" placeholder={L("Transaction ID (TrxID)", "Transaction ID (TrxID)")} aria-label={L("Transaction ID", "Transaction ID")}
                      className="w-full rounded-lg border border-[#d9be9b] bg-white px-3 py-2 font-mono uppercase text-[#3b2417] placeholder:font-sans placeholder:normal-case" />
                    <input value={proof.sender} onChange={(e) => setProof({ ...proof, sender: e.target.value })} maxLength={60} inputMode="tel" placeholder={L("Sent from (your number)", "যে নম্বর থেকে পাঠিয়েছেন")} aria-label={L("Sent from", "যে নম্বর থেকে")}
                      className="w-full rounded-lg border border-[#d9be9b] bg-white px-3 py-2 text-[#3b2417]" />
                  </div>
                </div>
              )}

              {err && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{err}</p>}
              {isCod && (
                <p className="mt-4 rounded-xl border border-[#eadfd1] bg-[#fcf8f3] p-4 text-sm text-[#4a3d33]">{L(`Your order goes to the shop now. Pay ${tk(due)} in cash to the delivery person when your door arrives.`, `অর্ডার এখনই দোকানে যাবে। দরজা আসলে ডেলিভারির লোককে ${tk(due)} ক্যাশ দিন।`)}</p>
              )}

              {((list && list.length > 0) || accounts.length > 0 || cod) && (
                <>
                  <button type="button" disabled={busy || !ruleKnown || !current || !amountOk || (!!account && proof.ref.trim().length < 4)} onClick={pay} className="mt-5 w-full rounded-lg bg-[#9b5528] py-3 text-base font-semibold text-white transition hover:bg-[#82461f] disabled:opacity-60">
                    {isCod
                      ? (busy ? L("Placing your order…", "অর্ডার হচ্ছে…") : L("Place order, pay on delivery", "অর্ডার করুন, ডেলিভারিতে পে করুন"))
                      : account
                      ? (busy ? L("Sending…", "পাঠানো হচ্ছে…") : L(`I have sent ${tk(taka || 0)}`, `${tk(taka || 0)} পাঠিয়েছি`))
                      : (busy ? L("Opening the payment page…", "পেমেন্ট পেজ খুলছে…") : !ruleKnown ? L("Loading…", "লোড হচ্ছে…") : L(`Pay ${tk(taka || 0)}`, `${tk(taka || 0)} পে করুন`))}
                  </button>
                  <p className="mt-2 text-center text-xs text-[#8a6f5a]">{isCod ? L("No payment now.", "এখন কোনো পেমেন্ট লাগবে না।") : account
                    ? L("The shop checks the transaction ID in their account and then confirms your payment.", "দোকান তাদের অ্যাকাউন্টে Transaction ID মিলিয়ে তারপর পেমেন্ট কনফার্ম করবে।")
                    : L("You pay on the gateway's own secure page. We never see your PIN or card number.", "পেমেন্ট হয় গেটওয়ের নিজের নিরাপদ পেজে। আপনার পিন বা কার্ড নম্বর আমরা দেখি না।")}</p>
                  {/* a way out at the bottom too, where the customer is after scrolling */}
                  <button type="button" onClick={onClose} className="mt-3 w-full rounded-lg border border-[#d9be9b] py-2.5 text-sm font-semibold text-[#8a6f5a] hover:bg-[#faf3ea]">{admin ? L("Close", "বন্ধ করুন") : L("Close, pay later from My Orders", "বন্ধ করুন, পরে My Orders থেকে পে করবেন")}</button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
