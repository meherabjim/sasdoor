import crypto from "crypto";
import { AiFileError, type AiResult } from "./aiToSvg";
import { sanitizeSvg } from "./svgSanitize";

/**
 * An SVG from any drawing program turned into a one-colour carving, keeping its real lines.
 * Exporters put colours in CSS classes and style="", which the sanitiser removes, so those are
 * written out as plain attributes first. Then dark becomes the carving colour and white cuts it.
 * If the drawing has real colours or gradients, a second version keeps them (colourSvg).
 */
const PROPS = new Set(["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "fill-rule", "clip-rule", "opacity", "fill-opacity", "stroke-opacity", "display"]);

const declarations = (css: string) => {
  const out: Record<string, string> = {};
  for (const part of css.split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    const k = part.slice(0, at).trim().toLowerCase();
    const v = part.slice(at + 1).replace(/!important/i, "").trim();
    if (PROPS.has(k) && v) out[k] = v;
  }
  return out;
};

function inlineStyles(text: string) {
  const classes = new Map<string, Record<string, string>>();
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    const css = m[1].replace(/<!\[CDATA\[|\]\]>/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const r of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const sel of r[1].split(",")) {
        const name = /^\s*\.([\w-]+)\s*$/.exec(sel)?.[1];
        if (name) classes.set(name, { ...classes.get(name), ...declarations(r[2]) });
      }
    }
  }
  return text.replace(/<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g, (whole, tag: string, attrs: string) => {
    if (/^style$/i.test(tag)) return whole;
    const read = (n: string) => new RegExp(`(?:^|\\s)${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
    const cls = read("class"), sty = read("style");
    if (!cls && !sty) return whole;
    const merged: Record<string, string> = {};
    for (const c of (cls?.[1] ?? cls?.[2] ?? "").split(/\s+/)) Object.assign(merged, classes.get(c));
    Object.assign(merged, declarations(sty?.[1] ?? sty?.[2] ?? ""));
    if (merged.display === "none") { merged.fill = "none"; merged.stroke = "none"; }
    delete merged.display;
    const shut = /\/\s*$/.test(attrs);
    let rest = attrs.replace(/\/\s*$/, "").replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/i, "");
    for (const k of Object.keys(merged)) rest = rest.replace(new RegExp(`\\s${k}\\s*=\\s*(?:"[^"]*"|'[^']*')`, "i"), "");
    const added = Object.entries(merged).map(([k, v]) => ` ${k}="${v.replace(/"/g, "'")}"`).join("");
    return `<${tag}${rest}${added}${shut ? "/" : ""}>`;
  });
}

function isLightColour(raw: string) {
  const v = raw.trim().toLowerCase();
  if (v === "white") return true;
  let c: number[] | null = null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
  if (hex) c = hex.length === 3 ? [...hex].map((h) => parseInt(h + h, 16)) : [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const rgb = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/.exec(v);
  if (rgb) c = rgb.slice(1, 4).map((p) => (p.endsWith("%") ? parseFloat(p) * 2.55 : parseFloat(p)));
  return !!c && Math.min(...c) >= 235;
}

export function svgToCarving(text: string): AiResult {
  if (text.length > 4_000_000) throw new AiFileError("This SVG is too large. Simplify it and upload it again.");
  const hadPicture = /<image\b/i.test(text);
  const clean = sanitizeSvg(inlineStyles(text.replace(/^﻿/, "").replace(/<\?xml[\s\S]*?\?>/i, "").replace(/<!--[\s\S]*?-->/g, "").trim()));
  if (!clean) throw new AiFileError("This SVG could not be read as a drawing.");
  const open = /^<svg[^>]*>/i.exec(clean)![0];
  let inner = clean.slice(open.length).replace(/<\/svg>\s*$/i, "");

  const attr = (tag: string, n: string) => new RegExp(`\\s${n}="([^"]*)"`, "i").exec(tag)?.[1];
  let box = (attr(open, "viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || box.some((n) => !isFinite(n)) || box[2] <= 0 || box[3] <= 0) {
    const w = parseFloat(attr(open, "width") ?? ""), h = parseFloat(attr(open, "height") ?? "");
    if (!(w > 0) || !(h > 0)) throw new AiFileError("This SVG has no size. Export it again with a viewBox.");
    box = [0, 0, w, h];
  }
  const rootFill = attr(open, "fill");
  const rootStroke = attr(open, "stroke");

  // a rectangle over the whole artboard, drawn first, is the paper
  let invert = false;
  const first = /^(?:\s|<defs>[\s\S]*?<\/defs>|<title>[\s\S]*?<\/title>|<desc>[\s\S]*?<\/desc>|<g[^>]*>)*(<rect\b[^>]*\/>)/.exec(inner);
  if (first) {
    const size = (n: string, full: number) => { const v = attr(first[1], n) ?? ""; return v.endsWith("%") ? parseFloat(v) >= 98 : parseFloat(v) >= full * 0.98; };
    if (size("width", box[2]) && size("height", box[3])) {
      const f = attr(first[1], "fill") ?? rootFill ?? "#000";
      if (f !== "none") { invert = !isLightColour(f); inner = inner.replace(first[1], ""); }
    }
  }
  const shapes = (inner.match(/<(path|rect|circle|ellipse|line|polyline|polygon)\b/g) ?? []).length;
  if (!shapes) throw new AiFileError(hadPicture ? "This SVG only holds a picture, with no drawn lines. Upload the picture itself (JPG or PNG)." : "No drawing was found in this SVG.");

  const COLOUR = /(\s(?:fill|stroke))="([^"]*)"/g;
  const painted = (v: string) => !/^(none|transparent)$/i.test(v.trim());
  const colours = [...inner.matchAll(COLOUR)].map((m) => m[2]).filter(painted);
  const defaultLight = isLightColour(rootFill ?? "#000");
  const anyDark = colours.some((c) => !isLightColour(c)) || (!defaultLight && /<(path|rect|circle|ellipse|polygon)\b(?![^>]*\sfill=)/.test(inner));
  const anyLight = colours.some(isLightColour) || defaultLight;
  // white artwork with nothing dark: the white is the drawing
  if (!anyDark && anyLight) invert = true;
  const inkOf = (v: string) => (isLightColour(v) ? invert : !invert);
  const cuts = anyDark && anyLight;
  const paint = (v: string) => (cuts ? (inkOf(v) ? "#fff" : "#000") : inkOf(v) ? "currentColor" : "none");
  // the contents of <defs> (clip shapes, gradients) keep what they have
  const named: Record<string, string> = { red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", orange: "#ffa500", purple: "#800080", pink: "#ffc0cb", brown: "#a52a2a", gold: "#ffd700", navy: "#000080", teal: "#008080", maroon: "#800000" };
  const hexOf = (raw: string) => {
    const v = raw.trim().toLowerCase();
    if (named[v]) return named[v];
    const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
    if (h) return "#" + (h.length === 3 ? [...h].map((x) => x + x).join("") : h);
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(v);
    return m ? "#" + m.slice(1, 4).map((x) => Math.round(+x).toString(16).padStart(2, "0")).join("") : null;
  };
  const coloured = (h: string) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return Math.max(...c) - Math.min(...c) > 24; };
  const stops = [...inner.matchAll(/\sstop-color="([^"]*)"/g)].map((m) => m[1]);
  const palette = [...colours, ...stops].map(hexOf).filter((h): h is string => !!h);
  const hasColour = palette.some(coloured);
  const colourBody = `<g fill="${rootFill && painted(rootFill) ? rootFill : "#000"}"${rootStroke && painted(rootStroke) ? ` stroke="${rootStroke}"` : ""}>${inner.replace(/currentColor/gi, "#000")}</g>`;
  const colourSvg = hasColour ? sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(" ")}">${colourBody}</svg>`) ?? undefined : undefined;
  const counts = new Map<string, number>();
  for (const h of palette) counts.set(h, (counts.get(h) ?? 0) + 1);
  const swatches = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([h]) => h);
  const recolour = (s: string) => s.split(/(<defs>[\s\S]*?<\/defs>)/).map((part, i) => (i % 2 ? part : part.replace(COLOUR, (m, k: string, v: string) => (painted(v) ? `${k}="${paint(v)}"` : m)))).join("");
  const wrapAttrs = `fill="${paint(rootFill && painted(rootFill) ? rootFill : "#000")}"${rootStroke && painted(rootStroke) ? ` stroke="${paint(rootStroke)}"` : ""}`;
  const art = `<g ${wrapAttrs}>${recolour(inner)}</g>`;
  const id = `sv${crypto.randomBytes(3).toString("hex")}m`;
  const body = cuts
    ? `<defs><mask id="${id}">${art}</mask></defs><rect x="${box[0]}" y="${box[1]}" width="${box[2]}" height="${box[3]}" fill="currentColor" mask="url(#${id})"/>`
    : art;
  const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(" ")}">${body}</svg>`);
  if (!svg) throw new AiFileError("This SVG could not be read as a drawing.");
  return { svg, shapes, warnings: hadPicture ? ["A picture inside the file was left out: only drawn shapes become carving."] : [], ...(colourSvg ? { colourSvg, colours: swatches } : {}) };
}
