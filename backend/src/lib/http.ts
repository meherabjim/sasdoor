import type { Request } from "express";
import { z, ZodTypeAny } from "zod";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const bad = (msg: string) => new HttpError(400, msg);
export const notFound = (what = "Data") => new HttpError(404, `${what} not found`);

export const ok = <T>(data: T, message?: string) => ({ success: true, message, data });

export function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join(".") || "input"}: ${i.message}`);
  }
  return r.data;
}

export const idParam = (req: Request, key = "id") => {
  const id = Number(req.params[key]);
  if (!Number.isInteger(id) || id <= 0) throw bad("Invalid id");
  return id;
};

/** For PUT/PATCH: keep only the keys the client actually sent (so zod defaults never overwrite data) */
export function onlySent<T extends Record<string, unknown>>(parsed: T, body: unknown): Partial<T> {
  const sent = body && typeof body === "object" ? Object.keys(body as object) : [];
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => sent.includes(k))) as Partial<T>;
}

// common zod pieces
export const zMoney = z.coerce.number().min(0, "cannot be negative");
export const zPercent = z.coerce.number().min(0, "cannot be negative").max(1000);
export const zBool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);

/**
 * A phone number from any country: 01712345678, +8801712345678, +1 (415) 555-0100, 07700 900123.
 * Spaces, dashes, dots and brackets are dropped so the same number always looks the same; what is
 * left must be 6-15 digits, optionally after a +. (Bangladesh numbers stay exactly as typed.)
 */
/** A phone number in one form: no spaces or dashes, and a Bangladeshi mobile as 01XXXXXXXXX (+880 and 880 dropped). */
export const normalizePhone = (v: string) => {
  const s = v.trim().replace(/[\s\-().]/g, "");
  return /^(\+?88)01\d{9}$/.test(s) ? s.replace(/^\+?88/, "") : s;
};
export const zPhone = z.string().trim().transform(normalizePhone).pipe(z.string().regex(/^\+?\d{6,15}$/, "Enter a valid phone number"));
