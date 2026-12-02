"use client";

import { getCountryCallingCode, type CountryCode } from "libphonenumber-js/min";
import { shopNow } from "@/lib/shop";

/**
 * Phone numbers for a shop in any country. The shop's country (Settings → Country & Time)
 * decides what a local number looks like; a number with + in front is taken as it is.
 */

/** For <input pattern>: a +, then digits with the usual spaces, dashes, dots and brackets. Same rule as the server. */
export const PHONE_PATTERN = "[+]?[0-9 ().\\-]{6,20}";

/** What a phone box shows before anything is typed. */
export function phonePlaceholder(): string {
  return shopNow().country === "BD" ? "01XXXXXXXXX" : `+${callingCode()} …`;
}

/** The shop country's dialling code: "880" for Bangladesh, "1" for the USA. */
export function callingCode(country = shopNow().country): string {
  try { return getCountryCallingCode(country as CountryCode); } catch { return ""; }
}

/**
 * Tidy a number the way the server stores it: no spaces or dashes.
 * In Bangladesh +8801712345678, 8801712345678 and 1712345678 all become 01712345678, as before.
 */
export function cleanPhone(raw: string): string {
  const v = raw.trim().replace(/[\s\-().]/g, "");
  if (shopNow().country === "BD") {
    const d = v.replace(/\D/g, "").replace(/^880/, "");
    if (/^1\d{9}$/.test(d)) return `0${d}`;
    if (/^01\d{9}$/.test(d)) return d;
  }
  return v;
}

/** A number as WhatsApp wants it (wa.me/…): country code first, digits only. */
export function waNumber(phone: string): string {
  const v = phone.trim();
  const d = v.replace(/\D/g, "");
  if (v.startsWith("+")) return d;
  if (d.startsWith("00")) return d.slice(2);
  const cc = callingCode();
  if (cc && d.startsWith(cc) && d.length > 10) return d;   // already has it, written without the +
  if (d.startsWith("0")) return `${cc}${d.slice(1)}`;      // a local number: trunk 0 becomes the code
  return `${cc}${d}`;
}
