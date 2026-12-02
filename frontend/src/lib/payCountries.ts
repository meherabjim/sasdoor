/**
 * Every country a customer can pay from (ISO 3166-1 alpha-2, without the uninhabited ones).
 * The names come from the browser's own list, so there is no table of names to keep up to date.
 */
const CODES = (
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ " +
  "NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ " +
  "UA UG US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

let names: Intl.DisplayNames | null = null;
/** "BD" → "Bangladesh" (or the code itself if this browser has no name list). */
export function countryName(code: string): string {
  try {
    names ??= new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * What people actually type for a country, besides its official name: "USA" for the United
 * States, "UK" for the United Kingdom. The first one is also shown in brackets in lists.
 */
const ALIASES: Record<string, string[]> = {
  US: ["USA", "America", "United States of America"], GB: ["UK", "Britain", "England", "Scotland", "Wales", "Great Britain"],
  AE: ["UAE", "Emirates", "Dubai", "Abu Dhabi"], SA: ["KSA", "Saudi"], KR: ["South Korea", "Korea"], KP: ["North Korea"],
  RU: ["Russia"], CZ: ["Czech Republic", "Czechia"], NL: ["Holland", "Netherlands"], MM: ["Burma", "Myanmar"],
  CI: ["Ivory Coast"], CD: ["DR Congo", "DRC", "Congo Kinshasa"], CG: ["Congo Brazzaville"], TR: ["Turkey", "Türkiye"],
  IR: ["Iran"], SY: ["Syria"], LA: ["Laos"], VN: ["Vietnam"], TW: ["Taiwan"], HK: ["Hong Kong"], MO: ["Macau"],
  BO: ["Bolivia"], VE: ["Venezuela"], TZ: ["Tanzania"], MD: ["Moldova"], PS: ["Palestine"], VA: ["Vatican"],
  BD: ["Bangladesh", "বাংলাদেশ"], IN: ["India", "Bharat"], PK: ["Pakistan"], LK: ["Sri Lanka", "Ceylon"], NP: ["Nepal"],
  MY: ["Malaysia"], SG: ["Singapore"], QA: ["Qatar"], KW: ["Kuwait"], OM: ["Oman"], BH: ["Bahrain"],
  DE: ["Germany", "Deutschland"], IT: ["Italy"], FR: ["France"], ES: ["Spain"], CH: ["Switzerland"], NZ: ["New Zealand"],
  CA: ["Canada"], AU: ["Australia"], JP: ["Japan"], CN: ["China"],
};
/** Letters only, no accents: "Côte d’Ivoire" and "cote divoire" match. */
const plain = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\u0980-\u09ff]/g, "");

/**
 * How well what someone typed fits a country: 3 = exactly its code or one of its names ("us", "uk"),
 * 2 = a name starts with it, 1 = a name contains it, 0 = no.
 */
export function countryScore(code: string, typed: string): number {
  const q = plain(typed);
  if (!q) return 0;
  const names = [countryName(code), ...(ALIASES[code] ?? [])].map(plain);
  if (q === code.toLowerCase() || names.includes(q)) return 3;
  if (names.some((n) => n.startsWith(q))) return 2;
  return names.some((n) => n.includes(q)) ? 1 : 0;
}

export const countryMatches = (code: string, typed: string) => countryScore(code, typed) > 0;

/** Countries for a search box, best fit first. */
export function searchCountries(typed: string, skip: string[] = [], limit = 8): string[] {
  return PAY_COUNTRIES.map(([c]) => [c, countryScore(c, typed)] as const)
    .filter(([c, s]) => s > 0 && !skip.includes(c))
    .sort((x, y) => y[1] - x[1])
    .slice(0, limit).map(([c]) => c);
}

/** "United States (USA)": the official name, plus the short one people know it by if it differs. */
export function countryLabel(code: string): string {
  const name = countryName(code);
  const short = (ALIASES[code] ?? []).find((a) => a.length <= 4 && a.toUpperCase() === a);
  return short ? `${name} (${short})` : name;
}

/** [code, name], Bangladesh first (most customers), then A to Z. */
export const PAY_COUNTRIES: [string, string][] = [
  ["BD", countryName("BD")],
  ...CODES.filter((c) => c !== "BD").map((c): [string, string] => [c, countryName(c)]).sort((a, b) => a[1].localeCompare(b[1])),
];
