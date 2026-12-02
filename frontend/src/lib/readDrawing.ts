/** A vector design file (.ai, .pdf, .svg) read by the server into a carving. Nothing is stored until it is saved. */
export type VectorDrawing = {
  /** One colour: takes the door's carving colour. */
  svg: string; shapes: number; warnings: string[];
  /** The same drawing in the file's own colours, when it has any. */
  colourSvg?: string; colours?: string[];
};

import { sanitizeSvg } from "@/lib/nokshi/sanitizeSvg";

export type DesignFileKind = "vector" | "image" | "unsupported";

const VECTOR = new Set(["ai", "pdf", "svg"]);
const IMAGE = new Set(["jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "avif"]);

const extOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

/** Which road a file takes: real vector lines, or a picture to trace. Goes by the name first, because Windows often sends no type for .ai. */
export function kindOfFile(file: File): DesignFileKind {
  const ext = extOf(file.name);
  if (VECTOR.has(ext)) return "vector";
  if (IMAGE.has(ext)) return "image";
  if (file.type === "image/svg+xml" || file.type === "application/pdf") return "vector";
  if (["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp", "image/avif"].includes(file.type)) return "image";
  return "unsupported";
}

/** What to do with a file that cannot be read here, in words the shop can act on. */
export function unsupportedMessage(file: File) {
  const ext = extOf(file.name);
  if (ext === "eps") return "EPS cannot be read directly. Open it in Illustrator and Save As .ai with \"Create PDF Compatible File\" ticked.";
  if (ext === "cdr") return "CorelDRAW files cannot be read directly. In CorelDRAW use Export and choose SVG or PDF.";
  if (ext === "psd") return "Photoshop files cannot be read directly. Export it as PNG or JPG.";
  if (["heic", "heif", "tif", "tiff"].includes(ext)) return "This picture type cannot be read here. Save it as JPG or PNG.";
  return "This file type cannot be used. Upload AI, PDF, SVG, JPG, PNG or WebP.";
}

/**
 * An SVG's page often has empty margins around the art, which would make the carving come out
 * small. The browser measures the real ink and the page is cropped to it.
 */
function cropToInk(d: VectorDrawing): VectorDrawing {
  const source = d.colourSvg ?? d.svg;
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:1000px;visibility:hidden";
  try {
    host.innerHTML = sanitizeSvg(source);
    document.body.appendChild(host);
    const root = host.querySelector("svg");
    if (!root) return d;
    root.setAttribute("width", "1000"); root.setAttribute("height", "1000");
    const old = root.viewBox.baseVal;
    // shapes inside a mask are not laid out, so a copy is measured
    const inMask = root.querySelector("mask > g");
    const target = (inMask ? root.appendChild(inMask.cloneNode(true)) : root.querySelector(":scope > g")) as SVGGElement | null;
    if (!target || !old.width) return d;
    const b = target.getBBox();
    if (!(b.width > 0) || !(b.height > 0)) return d;
    const pad = Math.max(b.width, b.height) * 0.015; // room for line thickness
    const x = Math.max(old.x, b.x - pad), y = Math.max(old.y, b.y - pad);
    const w = Math.min(old.x + old.width, b.x + b.width + pad) - x, h = Math.min(old.y + old.height, b.y + b.height + pad) - y;
    const box = [x, y, w, h].map((v) => +v.toFixed(3)).join(" ");
    const crop = (s: string) => s.replace(/(<svg\b[^>]*\bviewBox=")[^"]*"/i, `$1${box}"`);
    return { ...d, svg: crop(d.svg), ...(d.colourSvg ? { colourSvg: crop(d.colourSvg) } : {}) };
  } catch { return d; } finally { host.remove(); }
}

/** Keep the original file (a photo, or the AI/PDF/SVG as it came) so the order shows it later. */
export async function uploadSource(file: File): Promise<string> {
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000";
  const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${base}/api/admin/upload/source`, { method: "POST", body: fd, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.message || `Could not keep the original (${res.status})`);
  return j.data.url as string;
}

export async function readDrawing(file: File): Promise<VectorDrawing> {
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000";
  const token = typeof window !== "undefined" ? localStorage.getItem("accessToken") : null;
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${base}/api/admin/upload/drawing`, { method: "POST", body: fd, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.message || `Could not read the file (${res.status})`);
  return extOf(file.name) === "svg" ? cropToInk(j.data as VectorDrawing) : (j.data as VectorDrawing);
}
