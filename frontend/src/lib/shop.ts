"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { setShopTz } from "@/lib/shopTime";

/**
 * Who the shop is (Settings → Company): name, contact, currency, the language a new visitor
 * sees. Nothing on the site names a company itself; it all comes from here, so whoever runs
 * this site sets it once and every page, invoice, message and report follows.
 */
export type Shop = {
  name: string; phone: string | null; email: string | null; address: string | null; logo: string | null;
  country: string; timeZone: string; currency: string; language: "en" | "bn";
  /** How much a customer pays online before the order reaches the shop: the full price, an advance of payPercent, or any amount. */
  payRule: "FULL" | "PERCENT" | "ANY"; payPercent: number;
  /** The smallest online payment, in the shop currency. */
  payMinimum: number | string;
  /** Customers may choose cash on delivery. */
  cod?: boolean;
};

/** Before the first answer (or with the server off): neutral, never another company's name. */
const FALLBACK: Shop = { name: "", phone: null, email: null, address: null, logo: null, country: "BD", timeZone: "Asia/Dhaka", currency: "BDT", language: "en", payRule: "FULL", payPercent: 50, payMinimum: 10 };

let shop: Shop = FALLBACK;
let loading: Promise<Shop> | null = null;
const CHANGED = "sas:shop";

export const shopNow = () => shop;
/** The company name, or a plain word while it loads. */
export const shopName = () => shop.name || "Shop";

/** Fetch once per page load; every caller shares the same request. */
export function loadShop(): Promise<Shop> {
  loading ??= apiRequest<{ data: Partial<Shop> }>("/api/public/shop")
    .then((r) => { setShop(r.data); return shop; })
    .catch(() => { loading = null; return shop; });
  return loading;
}

/** After the admin saves: everything showing the name or prices draws again. */
export function setShop(next: Partial<Shop>) {
  shop = { ...shop, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) } as Shop;
  if (shop.timeZone) setShopTz(shop.timeZone);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

/** The shop, re-rendering when it arrives or changes. */
export function useShop(): Shop {
  const [s, set] = useState(shop);
  useEffect(() => {
    const sync = () => set(shop);
    window.addEventListener(CHANGED, sync);
    loadShop().then(sync);
    return () => window.removeEventListener(CHANGED, sync);
  }, []);
  return s;
}

const formatters = new Map<string, Intl.NumberFormat>();
function formatter(currency: string, decimals: number) {
  const key = `${currency}:${decimals}`;
  let f = formatters.get(key);
  if (!f) {
    try {
      // lakh/crore grouping where people count that way, thousands everywhere else
      f = new Intl.NumberFormat(currency === "BDT" || currency === "INR" ? "en-IN" : "en-US", {
        style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: decimals, maximumFractionDigits: decimals,
      });
    } catch {
      f = new Intl.NumberFormat("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }
    formatters.set(key, f);
  }
  return f;
}

/**
 * A price in the shop's currency: "৳54,138", "$451", "€1,200".
 * Whole units by default, like every price a customer reads; `decimals: 2` for the books.
 */
export function money(v: unknown, opts: { decimals?: number; currency?: string } = {}): string {
  const n = Number(v);
  const amount = Number.isFinite(n) ? n : 0;
  const decimals = opts.decimals ?? 0;
  return formatter(opts.currency ?? shop.currency, decimals).format(decimals ? amount : Math.round(amount));
}

/** Just the sign: "৳", "$", "€" (for an input's label). */
export function currencySign(currency = shop.currency): string {
  return formatter(currency, 0).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
}
