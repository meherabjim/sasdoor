"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ExternalLink, Eye, EyeOff, Globe, KeyRound } from "lucide-react";
import { api } from "@/lib/erp";
import Link from "next/link";
import { shopNow } from "@/lib/shop";
import { countryLabel, countryName, searchCountries } from "@/lib/payCountries";
import { Button, ErrorBox, Input, Loading, PageHeader, useAction, useLoad } from "@/components/erp/ui";

type GW = {
  id: string; displayName: string; enabled: boolean; sandbox: boolean; keyId: string | null; keySecret: string | null;
  /** The saved secret's last four characters; the secret itself never comes to the browser. */
  secretHint: string | null;
  currency: string; bdtPerUnit: string | number; countries: string[]; sortOrder: number; updatedAt: string; down: boolean;
};

/** What each gateway takes, its key names, and where the keys come from. Kept short on purpose. */
const INFO: Record<string, { takes: string; key: string; secret: string; keyOptional?: boolean; testKey?: [string, string]; help: string; who: string; url: string; color: string }> = {
  shurjopay: { takes: "bKash · Nagad · Rocket · Card · Bank", key: "Username", secret: "Password", testKey: ["sp_sandbox", "pyyk97hu&6u6"], help: "Apply for a merchant account; ShurjoPay sends the live username and password.", who: "Bangladeshi businesses", url: "https://shurjopay.com.bd", color: "#1f8a4c" },
  aamarpay: { takes: "bKash · Nagad · Rocket · Card · Bank", key: "Store ID", secret: "Signature key", testKey: ["aamarpaytest", "dbb74894e82415a2f7ff0ec3a97e4183"], help: "Apply for a merchant account; aamarPay sends the live Store ID and Signature key.", who: "Bangladeshi businesses", url: "https://aamarpay.com", color: "#0b6fb8" },
  sslcommerz: { takes: "bKash · Nagad · Rocket · Upay · Card · Bank", key: "Store ID", secret: "Store password", help: "Sign up for a sandbox store at developer.sslcommerz.com (the Store ID and password come by email). For real payments apply for a merchant account; SSLCommerz sends the live Store ID and password.", who: "Bangladeshi businesses", url: "https://developer.sslcommerz.com/registration/", color: "#0f4c97" },
  paypal: { takes: "PayPal account · Card", key: "Client ID", secret: "Client secret", help: "developer.paypal.com → Apps & Credentials → Create App.", who: "PayPal Business accounts that can receive money (Bangladeshi accounts generally cannot)", url: "https://developer.paypal.com/dashboard/applications", color: "#1b3a8f" },
  razorpay: { takes: "UPI · Card · Wallet", key: "Key ID", secret: "Key secret", help: "Razorpay Dashboard → Account & Settings → API Keys.", who: "Businesses registered in India", url: "https://dashboard.razorpay.com/app/keys", color: "#2b6de0" },
  stripe: { takes: "Card · Apple Pay · Google Pay", key: "Publishable key", secret: "Secret key (sk_…)", keyOptional: true, help: "Stripe Dashboard → Developers → API keys. Only the secret key is needed.", who: "Businesses in a country Stripe supports (not Bangladesh)", url: "https://dashboard.stripe.com/apikeys", color: "#5b4fe0" },
};
const FALLBACK = { takes: "", key: "Key", secret: "Secret", help: "", who: "", url: "", color: "#7a6a5d" };

const hasKeys = (id: string, k: string | null, s: string | null) => !!s?.trim() && (id === "stripe" || !!k?.trim());

/** The state of a gateway in two or three words. */
function Status({ g }: { g: GW }) {
  const [text, cls] = !hasKeys(g.id, g.keyId, g.secretHint) ? ["Not set up", "bg-stone-100 text-stone-600"]
    : !g.enabled ? ["Off", "bg-stone-100 text-stone-600"]
    : g.down ? ["On · server not answering", "bg-red-50 text-red-700"]
    : g.sandbox ? ["On · test mode", "bg-amber-50 text-amber-800"]
    : ["Live", "bg-emerald-50 text-emerald-700"];
  return <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}

function Switch({ on, disabled, busy, onChange, label }: { on: boolean; disabled?: boolean; busy?: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled || busy} onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? "bg-emerald-600" : "bg-stone-300"} ${disabled ? "cursor-not-allowed opacity-40" : ""} ${busy ? "opacity-60" : ""}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

function Gateway({ g, first, last, onMove, onSaved }: { g: GW; first: boolean; last: boolean; onMove: (dir: -1 | 1) => void; onSaved: () => void }) {
  const info = INFO[g.id] ?? FALLBACK;
  const ready = hasKeys(g.id, g.keyId, g.secretHint);
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [show, setShow] = useState(false);
  const [find, setFind] = useState("");
  const [f, setF] = useState({ displayName: g.displayName, keyId: g.keyId ?? "", keySecret: "", sandbox: g.sandbox, currency: g.currency, bdtPerUnit: String(g.bdtPerUnit), countries: g.countries });
  const toggle = useAction();
  const save = useAction();
  const test = useAction();
  const own = shopNow().currency;
  const foreign = f.currency !== own;
  const usingTestKey = !!info.testKey && f.keyId === info.testKey[0];
  const matches = find.trim() ? searchCountries(find, f.countries) : [];
  const setCountries = (countries: string[]) => setF({ ...f, countries });

  const turn = async (on: boolean) => { if (await toggle.run(() => api.put(`/api/admin/payment-gateways/${g.id}`, { enabled: on }))) onSaved(); };
  const saveAll = async () => {
    if (await save.run(() => api.put(`/api/admin/payment-gateways/${g.id}`, {
      displayName: f.displayName, keyId: f.keyId.trim() || null, ...(f.keySecret.trim() ? { keySecret: f.keySecret.trim() } : {}), sandbox: f.sandbox,
      currency: f.currency, bdtPerUnit: Number(f.bdtPerUnit), countries: f.countries,
    }), "Saved")) onSaved();
  };

  return (
    <section className="overflow-hidden rounded-xl border border-[#e8e0d6] bg-white">
      {/* the whole gateway in one line */}
      <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:px-5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ background: info.color }}>{g.displayName.slice(0, 2)}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-[#1f1712]">{g.displayName}</h2>
            <Status g={g} />
          </div>
          <p className="truncate text-xs text-[#7a6a5d]">{info.takes}{` · charges ${g.currency}`}{g.countries.length ? ` · ${g.countries.length === 1 ? countryName(g.countries[0]) : `${g.countries.length} countries`}` : " · all countries"}</p>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Move up" disabled={first} onClick={() => onMove(-1)} className="rounded-md p-1.5 text-[#7a6a5d] hover:bg-[#f3ece3] disabled:opacity-25"><ArrowUp className="h-4 w-4" /></button>
          <button type="button" aria-label="Move down" disabled={last} onClick={() => onMove(1)} className="rounded-md p-1.5 text-[#7a6a5d] hover:bg-[#f3ece3] disabled:opacity-25"><ArrowDown className="h-4 w-4" /></button>
        </div>
        <span title={ready ? "" : "Add the keys first"}>
          <Switch on={g.enabled} disabled={!ready} busy={toggle.busy} onChange={turn} label={`Turn ${g.displayName} ${g.enabled ? "off" : "on"}`} />
        </span>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 rounded-lg border border-[#e0d6ca] px-3 py-1.5 text-sm text-[#4a3d33] hover:bg-[#faf7f3]">
          {ready ? "Settings" : "Set up"} <ChevronDown className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
        </button>
      </div>

      {open && (
        <div className="grid gap-5 border-t border-[#efe8df] bg-[#fcfaf7] px-4 py-5 sm:px-5 lg:grid-cols-2">
          {/* keys and mode */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-[#1f1712]"><KeyRound className="h-4 w-4" />Keys</p>
              <button type="button" onClick={() => setHelp(!help)} className="text-xs font-semibold text-[#8a5a1c] hover:underline">{help ? "Hide help" : "Where do I get these?"}</button>
            </div>
            {help && (
              <div className="rounded-lg bg-white p-3 text-xs leading-5 text-[#4a3d33] ring-1 ring-[#efe8df]">
                <p>{info.help}</p>
                <p className="mt-1 text-[#7a6a5d]">Who can sign up: {info.who}.</p>
                <div className="mt-2 flex flex-wrap gap-3">
                  {info.url && <a href={info.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#8a5a1c] hover:underline">Open {g.displayName}<ExternalLink className="h-3 w-3" /></a>}
                  {info.testKey && <button type="button" onClick={() => setF({ ...f, keyId: info.testKey![0], keySecret: info.testKey![1], sandbox: true })} className="font-semibold text-[#8a5a1c] hover:underline">Fill in the public test keys</button>}
                </div>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-[#7a6a5d]">{info.key}{info.keyOptional ? " (optional)" : ""}
                <Input id={`pg-${g.id}-key`} value={f.keyId} autoComplete="off" onChange={(e) => setF({ ...f, keyId: e.target.value })} className="mt-1" />
              </label>
              <label className="block text-xs font-medium text-[#7a6a5d]">{info.secret}
                <span className="relative mt-1 block">
                  <Input id={`pg-${g.id}-secret`} type={show ? "text" : "password"} value={f.keySecret} autoComplete="new-password" placeholder={g.secretHint ? `Saved (${g.secretHint}). Empty keeps it` : ""} onChange={(e) => setF({ ...f, keySecret: e.target.value })} className="pr-9" />
                  <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide" : "Show"} className="absolute inset-y-0 right-2 text-[#9a8b7e] hover:text-[#1f1712]">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                </span>
              </label>
            </div>
            <div>
              <p className="mb-1 text-xs font-medium text-[#7a6a5d]">Mode</p>
              <div className="inline-flex rounded-lg border border-[#e0d6ca] bg-white p-0.5 text-sm">
                {([[true, "Test (no real money)"], [false, "Live (real money)"]] as const).map(([v, l]) => (
                  <button key={l} type="button" disabled={!v && usingTestKey} onClick={() => setF({ ...f, sandbox: v })}
                    className={`rounded-md px-3 py-1 ${f.sandbox === v ? (v ? "bg-amber-500 font-semibold text-white" : "bg-emerald-600 font-semibold text-white") : "text-[#4a3d33] hover:bg-[#faf7f3] disabled:opacity-40"}`}>{l}</button>
                ))}
              </div>
              {usingTestKey && <p className="mt-1 text-xs text-[#7a6a5d]">These are the public test keys: Live needs your own.</p>}
            </div>
          </div>

          {/* who sees it, and how it is shown */}
          <div className="space-y-3">
            <label className="block text-xs font-medium text-[#7a6a5d]">Name shown to customers
              <Input id={`pg-${g.id}-name`} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} className="mt-1" />
            </label>
            {foreign && (
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-[#7a6a5d]">Charges in
                  <Input id={`pg-${g.id}-cur`} maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} className="mt-1" />
                </label>
                <label className="block text-xs font-medium text-[#7a6a5d]">{own} per 1 {f.currency}
                  <Input id={`pg-${g.id}-rate`} type="number" min={0} step="0.01" value={f.bdtPerUnit} onChange={(e) => setF({ ...f, bdtPerUnit: e.target.value })} className="mt-1" />
                </label>
              </div>
            )}
            <div>
              <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-[#7a6a5d]"><Globe className="h-3.5 w-3.5" />Offered in</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {f.countries.length === 0
                  ? <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">All countries</span>
                  : f.countries.map((c) => (
                    <span key={c} className="inline-flex items-center gap-1 rounded-full bg-white py-1 pl-3 pr-1.5 text-xs font-medium text-[#1f1712] ring-1 ring-[#e0d6ca]">
                      {countryName(c)}
                      <button type="button" onClick={() => setCountries(f.countries.filter((x) => x !== c))} aria-label={`Remove ${countryName(c)}`} className="rounded-full px-1 text-[#7a6a5d] hover:bg-[#f3ece3]">×</button>
                    </span>
                  ))}
                {f.countries.length > 0 && <button type="button" onClick={() => setCountries([])} className="px-1 text-xs font-semibold text-[#8a5a1c] hover:underline">All countries</button>}
              </div>
              <div className="relative mt-2">
                <Input id={`pg-${g.id}-find`} placeholder="Limit to a country: type USA, UK, India…" value={find} autoComplete="off"
                  onChange={(e) => setFind(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (matches[0]) { setCountries([...f.countries, matches[0]]); setFind(""); } } }} />
                {matches.length > 0 && (
                  <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-[#e0d6ca] bg-white shadow-lg">
                    {matches.map((c) => (
                      <li key={c}><button type="button" onClick={() => { setCountries([...f.countries, c]); setFind(""); }} className="flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-[#faf7f3]">{countryLabel(c)}<span className="text-xs text-[#9a8b7e]">{c}</span></button></li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#efe8df] pt-4 lg:col-span-2">
            {!hasKeys(g.id, f.keyId, f.keySecret || g.secretHint) && <p className="mr-auto text-xs text-[#7a6a5d]">Add the keys, save, then switch it on above.</p>}
            <Button variant="ghost" type="button" busy={test.busy} disabled={!ready} onClick={() => test.run(() => api.post(`/api/admin/payment-gateways/${g.id}/test`))}>Test connection</Button>
            <Button type="button" busy={save.busy} onClick={saveAll}>Save</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export default function PaymentsPage() {
  const { data, loading, error, reload } = useLoad<GW[]>("/api/admin/payment-gateways");
  const move = useAction();
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading || !data) return <Loading />;
  const list = [...data].sort((a, b) => a.sortOrder - b.sortOrder);
  const live = list.filter((g) => g.enabled && !g.down);

  // swap places with the neighbour; positions are rewritten 1, 2, 3… so they never tie
  const onMove = async (i: number, dir: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + dir]] = [next[i + dir], next[i]];
    if (await move.run(() => Promise.all(next.map((g, k) => api.put(`/api/admin/payment-gateways/${g.id}`, { sortOrder: k + 1 }))), "Order saved")) reload();
  };

  return (
    <div>
      <PageHeader title="Payment Gateways" sub="How customers pay online. The top of the list is shown first." />
      <div className={`mb-5 rounded-xl px-4 py-3 text-sm ${live.length ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
        {live.length
          ? <>Customers can pay with <b>{live.map((g) => g.displayName).join(", ")}</b>.{live.some((g) => g.sandbox) && " Test mode takes no real money."}</>
          : "No payment method is on yet: customers cannot pay online."}
      </div>
      <p className="-mt-2 mb-5 text-xs text-[#7a6a5d]">How much a customer must pay before the order reaches you (full, half or any amount) is set in <Link href="/admin/settings/payment-system" className="font-semibold text-[#8a5a1c] hover:underline">Payment System</Link>.</p>
      <div key={data.map((g) => g.updatedAt).join()} className="space-y-3">
        {list.map((g, i) => (
          <Gateway key={g.id} g={g} first={i === 0} last={i === list.length - 1} onMove={(d) => onMove(i, d)} onSaved={reload} />
        ))}
      </div>
      <p className="mt-4 text-xs text-[#9a8b7e]">Keys are stored as typed, so only give this panel to people you trust with them. Money taken online is added to the order automatically.</p>
    </div>
  );
}
