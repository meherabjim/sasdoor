"use client";

import { useEffect, useState } from "react";

/**
 * The shop's time zone (Settings → Region & time). Every date on the site is shown in it, so
 * a payment at 1am in Dhaka is "today" for the shop whatever computer the page is opened on.
 */
let tz = "Asia/Dhaka";
let loading: Promise<void> | null = null;
const CHANGED = "sas:shop-tz";

export const shopTz = () => tz;

/** After the shop saves a new zone: everything showing dates draws again. */
export function setShopTz(next: string) {
  if (!next || next === tz) return;
  tz = next;
  window.dispatchEvent(new Event(CHANGED));
}

/** The shop's zone, fetched once per page load; the component re-renders when it arrives or changes. */
export function useShopTimeZone() {
  const [zone, setZone] = useState(tz);
  useEffect(() => {
    const sync = () => setZone(tz);
    window.addEventListener(CHANGED, sync);
    // one request for the whole shop profile (lib/shop), which sets the zone when it lands
    loading ??= import("@/lib/shop").then((m) => { void m.loadShop(); }).catch(() => { loading = null; });
    return () => window.removeEventListener(CHANGED, sync);
  }, []);
  return zone;
}

/** The time zones of a country, from the browser itself ("BD" → ["Asia/Dhaka"]). Empty if this browser cannot say. */
export function zonesOf(country: string): string[] {
  try {
    const l = new Intl.Locale(`und-${country}`) as Intl.Locale & { getTimeZones?: () => string[]; timeZones?: string[] };
    return l.getTimeZones?.() ?? l.timeZones ?? [];
  } catch {
    return [];
  }
}

/** Every zone the browser knows, for a country it cannot answer for. */
export function allZones(): string[] {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return [tz]; }
}

/** "GMT+6", "GMT-5" … for a zone, right now. */
export function zoneOffset(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}
