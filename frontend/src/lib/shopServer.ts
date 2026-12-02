/**
 * The company profile for pages drawn on the server (page titles, Privacy, Terms).
 * The browser side uses lib/shop instead. Cached for a minute, so a rename shows up quickly
 * without asking the API on every request.
 */
const API = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000";

export type ServerShop = { name: string; email: string | null; phone: string | null; address: string | null };

export async function getShopServer(): Promise<ServerShop> {
  try {
    const r = await fetch(`${API}/api/public/shop`, { next: { revalidate: 60 } });
    if (!r.ok) throw new Error(String(r.status));
    const d = (await r.json()).data ?? {};
    return { name: d.name || "Our shop", email: d.email ?? null, phone: d.phone ?? null, address: d.address ?? null };
  } catch {
    // API not reachable while building or starting: a neutral name rather than a failed page
    return { name: "Our shop", email: null, phone: null, address: null };
  }
}
