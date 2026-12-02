import { Router } from "express";
import { z } from "zod";
import { prisma, Tx } from "../config/prisma";
import { ok, parse, zPercent } from "../lib/http";
import { zAccount } from "../lib/payAccounts";

const r = Router();
const KNOWN_CURRENCIES = new Set((Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("currency"));
/**
 * The one settings row, created on first read.
 *
 * Takes the caller's transaction when there is one. It must: this is an upsert, so it is a
 * write, and a write on the global client from inside an interactive transaction asks the
 * pool for a second connection while the first is still held. Enough orders at once and
 * every connection is held by a transaction waiting for a connection.
 */
export const getSettings = (db: Tx = prisma) => db.setting.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });

r.get("/", async (_req, res) => res.json(ok(await getSettings())));

r.put("/", async (req, res) => {
  const num = z.coerce.number().positive();
  const b = parse(z.object({
    doorThicknessInch: num, frameWidthInch: num, frameThicknessInch: num, wastagePercent: zPercent,
    planingAllowanceInch: z.coerce.number().min(0).max(2),
    minHeightFt: num, maxHeightFt: num, singleMinWidthFt: num, singleMaxWidthFt: num, doubleMinWidthFt: num, doubleMaxWidthFt: num,
    bigDoorSqftPerLeaf: num, bigDoorExtraPercent: zPercent,
    profitWoodPercent: zPercent, profitColorPercent: zPercent, profitDesignPercent: zPercent, profitLabourPercent: zPercent,
    companyName: z.string().trim().min(1).max(80), companyPhone: z.string().trim().nullish(), companyAddress: z.string().trim().nullish(), companyLogo: z.string().trim().nullish(),
    companyEmail: z.string().trim().email().or(z.literal("")).nullish().transform((v) => v || null),
    // a currency the runtime can format: anything else would break every price on the site
    // a real currency the runtime knows (any well-formed three letters would format, so ask for the list)
    currency: z.string().trim().toUpperCase().length(3).refine((c) => KNOWN_CURRENCIES.has(c), "Unknown currency"),
    defaultLanguage: z.enum(["en", "bn"]),
    setupDone: z.boolean(),
    // how much a customer pays online before the order reaches the shop (lib/payRule.ts)
    payRule: z.enum(["FULL", "PERCENT", "ANY"]),
    payPercent: z.coerce.number().int().min(1).max(99),
    payMinimum: z.coerce.number().min(0).max(1_000_000),
    // "Admin permission": the admin may handle payments by hand (lib/payAccounts.ts → adminMayHandle)
    manualPayments: z.boolean(),
    payAccounts: z.array(zAccount).max(12),
    cashOnDelivery: z.boolean(),
    shopCountry: z.string().trim().toUpperCase().length(2),
    // a name the runtime knows, e.g. Asia/Dhaka: anything else would break every date on the site
    timeZone: z.string().trim().refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone"),
  }).partial().refine((v) => v.minHeightFt === undefined || v.maxHeightFt === undefined || v.minHeightFt < v.maxHeightFt, "min height must be less than max height"), req.body);
  await getSettings();
  res.json(ok(await prisma.setting.update({ where: { id: 1 }, data: b }), "Settings saved"));
});

export default r;
