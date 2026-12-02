"use client";

import { useEffect, useState } from "react";
import { Clock, Info } from "lucide-react";
import { api } from "@/lib/erp";
import { countryLabel, PAY_COUNTRIES } from "@/lib/payCountries";
import { allZones, setShopTz, zoneOffset, zonesOf } from "@/lib/shopTime";
import { Button, Card, ErrorBox, Field, Loading, PageHeader, useAction, useLoad } from "@/components/erp/ui";

type S = { shopCountry: string; timeZone: string };

const select = "w-full rounded-lg border border-[#e0d6ca] bg-white px-3 py-2.5 text-sm text-[#1f1712] outline-none focus:border-[#c8963e]";

/** "Asia/Dhaka" → "Dhaka (GMT+6)" */
const zoneLabel = (z: string) => `${z.split("/").pop()!.replace(/_/g, " ")} (${zoneOffset(z) || z})`;

function Form({ saved, onSaved }: { saved: S; onSaved: () => void }) {
  const [country, setCountry] = useState(saved.shopCountry);
  const [zone, setZone] = useState(saved.timeZone);
  const { busy, run } = useAction();
  const own = zonesOf(country);
  // a country the browser cannot answer for: let the shop pick from every zone
  const choices = own.length ? own : allZones();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(t); }, []);

  const pickCountry = (c: string) => {
    setCountry(c);
    const z = zonesOf(c);
    // one zone: that is the answer. Several (USA, Australia…): keep the current one if it belongs, else the first
    if (z.length) setZone(z.includes(zone) ? zone : z[0]);
  };

  const save = async () => {
    if (await run(() => api.put("/api/admin/settings", { shopCountry: country, timeZone: zone }), "Saved: dates and reports now use this time")) {
      setShopTz(zone);
      onSaved();
    }
  };

  const clock = (z: string) => now.toLocaleString("en-GB", { timeZone: z, weekday: "long", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
      <Card title="Where the shop is">
        <div className="grid gap-4">
          <Field label="Country" hint="Choosing it sets the time zone">
            <select id="rg-country" className={select} value={country} onChange={(e) => pickCountry(e.target.value)}>
              {PAY_COUNTRIES.map(([c]) => <option key={c} value={c}>{countryLabel(c)}</option>)}
            </select>
          </Field>
          <Field label="Time zone" hint={own.length > 1 ? `${countryLabel(country)} has ${own.length} time zones: pick the shop's city` : own.length === 1 ? "Set automatically from the country" : "Pick the shop's city"}>
            <select id="rg-zone" className={select} value={zone} onChange={(e) => setZone(e.target.value)} disabled={own.length === 1}>
              {!choices.includes(zone) && <option value={zone}>{zoneLabel(zone)}</option>}
              {choices.map((z) => <option key={z} value={z}>{zoneLabel(z)}</option>)}
            </select>
          </Field>
          <div className="flex justify-end">
            <Button busy={busy} type="button" onClick={save} disabled={country === saved.shopCountry && zone === saved.timeZone}>Save</Button>
          </div>
        </div>
      </Card>

      <Card title="Time in the shop">
        <div className="flex items-start gap-3">
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#a0712a]" />
          <div>
            <p className="text-lg font-semibold text-[#1f1712] [font-variant-numeric:tabular-nums]">{clock(zone)}</p>
            <p className="mt-1 text-sm text-[#7a6a5d]">{zoneLabel(zone)}</p>
            {zone !== saved.timeZone && <p className="mt-2 text-xs text-amber-800">Not saved yet. Now in use: {zoneLabel(saved.timeZone)}.</p>}
          </div>
        </div>
      </Card>
    </div>
  );
}

export default function RegionPage() {
  const { data, loading, error, reload } = useLoad<S>("/api/admin/settings");
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading || !data) return <Loading />;
  return (
    <div>
      <PageHeader title="Country & Time" sub="The shop's country and time zone. Every date on the site, and the daily and weekly payment reports, follow it." />
      <div className="mb-5 flex gap-3 rounded-xl border border-[#ead9bd] bg-[#fbf5ea] p-4 text-sm text-[#4a3d33]">
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#a0712a]" />
        <div>A payment made at 1 am belongs to that day in the shop&apos;s time, wherever the page is opened from. Change the country and the time zone changes with it; dates already shown update at once.</div>
      </div>
      <Form key={`${data.shopCountry}-${data.timeZone}`} saved={data} onSaved={reload} />
    </div>
  );
}
