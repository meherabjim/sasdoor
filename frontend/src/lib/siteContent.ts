import en from "@/messages/en.json";
import bn from "@/messages/bn.json";
import { SITE_ASSETS, ORIGINAL_SRC } from "@/lib/siteAssets";

export type ContentItem = { page: string; section: string; key: string; textEn: string | null; textBn: string | null; image: string | null; visible: boolean };

/** page values used in SiteContent */
export const CT = { TEXT: "text", IMAGE: "image", SECTION: "section", PORTFOLIO: "portfolio" } as const;

// keep pristine copies so overrides can be removed without reload
const DEFAULT_EN = JSON.parse(JSON.stringify(en));
const DEFAULT_BN = JSON.parse(JSON.stringify(bn));
export const defaultMessages = { en: DEFAULT_EN as typeof en, bn: DEFAULT_BN as typeof bn };

function setPath(obj: any, path: string, value: string) {
  const parts = path.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) { if (cur == null) return; cur = cur[parts[i]]; }
  if (cur != null && typeof cur[parts[parts.length - 1]] === "string") cur[parts[parts.length - 1]] = value;
}
function restore(target: any, source: any) {
  for (const k of Object.keys(source)) {
    if (source[k] && typeof source[k] === "object") restore(target[k], source[k]);
    else target[k] = source[k];
  }
}

/** The name the built-in text was written with. Whatever the shop is called replaces it. */
const BUILT_IN_NAME = /SAS ?DOOR|SAS Door/gi;
function rename(obj: Record<string, unknown>, name: string) {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === "object") rename(v as Record<string, unknown>, name);
    else if (typeof v === "string") obj[k] = v.replace(BUILT_IN_NAME, name);
  }
}

/** Company details from Settings → Company, laid over the built-in text before the admin's own edits. */
export type ShopText = { name?: string | null; address?: string | null };

/** Apply admin overrides onto the shared message objects and image objects */
export function applyContent(items: ContentItem[], shop: ShopText = {}) {
  restore(en, DEFAULT_EN); restore(bn, DEFAULT_BN);
  const name = shop.name?.trim();
  if (name) { rename(en, name); rename(bn, name); }
  const address = shop.address?.trim();
  if (address) {
    // the shop's own address instead of the sample one; a second line (factory…) only if the admin writes one
    en.footer.office = address; bn.footer.office = address;
    en.footer.factory = ""; bn.footer.factory = "";
  }
  Object.entries(SITE_ASSETS).forEach(([k, v]) => (v.img.src = ORIGINAL_SRC[k]));
  for (const it of items) {
    if (it.page === CT.TEXT) {
      if (it.textEn) setPath(en, it.key, it.textEn);
      if (it.textBn) setPath(bn, it.key, it.textBn);
    } else if (it.page === CT.IMAGE && it.image && SITE_ASSETS[it.key]) {
      SITE_ASSETS[it.key].img.src = it.image;
    }
  }
}

export const hiddenSections = (items: ContentItem[]) => new Set(items.filter((i) => i.page === CT.SECTION && !i.visible).map((i) => i.key));

export type PortfolioProject = { titleEn: string; titleBn: string; subtitleEn: string; subtitleBn: string; image: string };
export function portfolioProjects(items: ContentItem[]): PortfolioProject[] | null {
  const row = items.find((i) => i.page === CT.PORTFOLIO && i.key === "projects");
  if (!row?.textEn) return null;
  try { return JSON.parse(row.textEn); } catch { return null; }
}
