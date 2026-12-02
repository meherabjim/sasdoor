"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Building2, Clock, ImageIcon, Info, TriangleAlert } from "lucide-react";
import { api } from "@/lib/erp";
import { money, setShop } from "@/lib/shop";
import { countryLabel } from "@/lib/payCountries";
import { Button, Card, ErrorBox, Field, Input, Loading, PageHeader, useAction, useLoad } from "@/components/erp/ui";

type S = {
  companyName: string; companyPhone: string | null; companyEmail: string | null; companyAddress: string | null;
  currency: string; defaultLanguage: "en" | "bn"; setupDone: boolean; shopCountry: string; timeZone: string;
};

const select = "w-full rounded-lg border border-[#e0d6ca] bg-white px-3 py-2.5 text-sm text-[#1f1712] outline-none focus:border-[#c8963e]";

/** The ones most shops pick, first; then every currency the browser knows. */
const COMMON = ["BDT", "USD", "EUR", "GBP", "INR", "AED", "SAR", "QAR", "KWD", "MYR", "SGD", "CAD", "AUD", "PKR", "NPR", "LKR"];
function currencies(): { code: string; label: string }[] {
  let all: string[] = COMMON;
  try { all = (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("currency"); } catch { /* old browser: the common list */ }
  let names: Intl.DisplayNames | null = null;
  try { names = new Intl.DisplayNames(["en"], { type: "currency" }); } catch { /* codes only */ }
  const label = (c: string) => `${c} · ${names?.of(c) ?? c} (${money(0, { currency: c }).replace(/[\d.,\s]/g, "") || c})`;
  const rest = all.filter((c) => !COMMON.includes(c));
  return [...COMMON, ...rest].map((code) => ({ code, label: label(code) }));
}

function Form({ saved, onSaved }: { saved: S; onSaved: () => void }) {
  const [f, setF] = useState({
    companyName: saved.companyName ?? "", companyPhone: saved.companyPhone ?? "", companyEmail: saved.companyEmail ?? "",
    companyAddress: saved.companyAddress ?? "", currency: saved.currency || "BDT", defaultLanguage: saved.defaultLanguage || "en",
  });
  const { busy, run } = useAction();
  const list = useMemo(() => currencies(), []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const currencyChanged = f.currency !== saved.currency;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      companyName: f.companyName.trim(), companyPhone: f.companyPhone.trim() || null, companyEmail: f.companyEmail.trim() || null,
      companyAddress: f.companyAddress.trim() || null, currency: f.currency, defaultLanguage: f.defaultLanguage, setupDone: true,
    };
    if (await run(() => api.put("/api/admin/settings", body), saved.setupDone ? "Saved" : "Your company is set up")) {
      // every page, price and the header follow at once, no reload
      setShop({ name: body.companyName, phone: body.companyPhone, email: body.companyEmail, address: body.companyAddress, currency: body.currency, language: body.defaultLanguage });
      onSaved();
    }
  };

  return (
    <form onSubmit={save} className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <div className="grid gap-5">
        <Card title="Your company">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company name" hint="On every page, invoice, message and payment page" className="sm:col-span-2">
              <Input id="co-name" required maxLength={80} value={f.companyName} onChange={set("companyName")} placeholder="e.g. Royal Doors Ltd." />
            </Field>
            <Field label="Phone" hint="Shown to customers. Any country's format">
              <Input id="co-phone" value={f.companyPhone} onChange={set("companyPhone")} placeholder="+880 1712 345678" />
            </Field>
            <Field label="Email" hint="Shown to customers">
              <Input id="co-email" type="email" value={f.companyEmail} onChange={set("companyEmail")} placeholder="hello@yourcompany.com" />
            </Field>
            <Field label="Address" hint="In the website footer and on prints" className="sm:col-span-2">
              <textarea id="co-address" rows={2} value={f.companyAddress} onChange={set("companyAddress")} className={select} placeholder="Street, city, country" />
            </Field>
          </div>
        </Card>

        <Card title="Money and language">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Currency" hint={`Prices look like ${money(12500, { currency: f.currency })}`}>
              <select id="co-currency" className={select} value={f.currency} onChange={set("currency")}>
                {list.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
              </select>
            </Field>
            <Field label="Website language for new visitors" hint="Visitors can still switch at the top of the site">
              <select id="co-lang" className={select} value={f.defaultLanguage} onChange={set("defaultLanguage")}>
                <option value="en">English</option>
                <option value="bn">বাংলা (Bangla)</option>
              </select>
            </Field>
          </div>
          {currencyChanged && (
            <div className="mt-4 flex gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Prices are not converted. A price of 5,000 stays 5,000, now in {f.currency}. Change the currency before entering your prices, or check them after.</span>
            </div>
          )}
        </Card>

        <div className="flex justify-end">
          <Button busy={busy}>{saved.setupDone ? "Save" : "Finish setup"}</Button>
        </div>
      </div>

      <div className="grid content-start gap-5">
        <Card title="Also yours to set">
          <ul className="grid gap-3 text-sm text-[#4a3d33]">
            <li className="flex gap-2.5">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#a0712a]" />
              <span><Link href="/admin/settings/region" className="font-semibold text-[#a0712a] underline underline-offset-2">Country & Time</Link>: now {countryLabel(saved.shopCountry)}, {saved.timeZone}. Dates and daily reports follow it.</span>
            </li>
            <li className="flex gap-2.5">
              <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#a0712a]" />
              <span><Link href="/admin/website" className="font-semibold text-[#a0712a] underline underline-offset-2">Website Content</Link>: your logo, photos and the website&apos;s text.</span>
            </li>
            <li className="flex gap-2.5">
              <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-[#a0712a]" />
              <span><Link href="/admin/settings/payment-gateways" className="font-semibold text-[#a0712a] underline underline-offset-2">Payment Gateways</Link>: how customers pay you online.</span>
            </li>
          </ul>
        </Card>
      </div>
    </form>
  );
}

export default function CompanyPage() {
  const { data, loading, error, reload } = useLoad<S>("/api/admin/settings");
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div>
      <PageHeader title="Company" sub="Who you are. The whole site, every invoice, message and report uses these details." />
      {!data.setupDone && (
        <div className="mb-5 flex gap-3 rounded-xl border border-[#e2b35c] bg-[#fdf6e7] p-4 text-sm text-[#4a3d33]">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#a0712a]" />
          <div><b>Welcome.</b> Fill in your company and press Finish setup. You can change any of it later.</div>
        </div>
      )}
      <Form key={`${data.companyName}-${data.currency}-${String(data.setupDone)}`} saved={data} onSaved={reload} />
    </div>
  );
}
