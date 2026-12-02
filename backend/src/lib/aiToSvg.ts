import crypto from "crypto";
import { pathToFileURL } from "url";
import { sanitizeSvg } from "./svgSanitize";

/**
 * An Adobe Illustrator file turned into a carving.
 *
 * A modern .ai file (saved with "Create PDF Compatible File") holds its artwork as PDF. This reads
 * the real vector outlines from it, so nothing is traced and the curves stay exactly as drawn. The
 * main result is one-colour and takes the door's carving colour: white shapes drawn over dark ones
 * are cut out of them, clipping masks are kept and hidden layers are left out. If the artwork has
 * real colours or gradients, a second version keeps them exactly (colourSvg).
 */
export class AiFileError extends Error {}

export type AiResult = { svg: string; shapes: number; warnings: string[]; colourSvg?: string; colours?: string[] };

type M = [number, number, number, number, number, number];
type Box = { x0: number; y0: number; x1: number; y1: number };
type Rgb = [number, number, number];
type Clip = { id: string; d: string; evenOdd: boolean };
type State = {
  ctm: M; fill: Rgb; stroke: Rgb; fillA: number; strokeA: number; fillGrad: string | null; strokeGrad: string | null;
  width: number; cap: number; join: number; dash: number[]; clips: Clip[]; clipBox: Box | null;
};
type Shape = { d: string; stroke: boolean; evenOdd: boolean; width: number; cap: number; join: number; dash: number[]; light: boolean; clips: Clip[]; box: Box; simple: boolean; paint: string; alpha: number; rgb: Rgb };

const MAX_SHAPES = 80_000;
const TIME_LIMIT_MS = 60_000;

const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const num = (v: number) => String(Math.round(v * 1000) / 1000);
const scaleOf = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
/** White or nearly: in a one-colour carving this is "no wood raised here". */
const isLight = (c: Rgb) => Math.min(c[0], c[1], c[2]) >= 235;
const overlap = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const meet = (a: Box, b: Box | null): Box | null => {
  if (!b) return a;
  const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
  return r.x1 > r.x0 && r.y1 > r.y0 ? r : null;
};
const hexOf = (c: Rgb) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const rgbOf = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
/** A real colour, as opposed to black, white or grey. */
const isColoured = (c: Rgb) => Math.max(...c) - Math.min(...c) > 24;

/** pdf.js gives a colour as bytes or as "#rrggbb", depending on the operator. */
function toRgb(a: unknown[]): Rgb {
  const v = a[0];
  if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)];
  const list = (a.length >= 3 ? a : (v as ArrayLike<number>)) as ArrayLike<unknown>;
  return [Number(list?.[0] ?? 0), Number(list?.[1] ?? 0), Number(list?.[2] ?? 0)];
}

/** Loaded by file address: pdf.js is an ES module and this project compiles to CommonJS. */
const loadPdfJs = () => new Function("u", "return import(u)")(pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href) as Promise<any>;

export async function aiToSvg(file: Buffer): Promise<AiResult> {
  const head = file.subarray(0, 1024).toString("latin1");
  if (!head.includes("%PDF-")) {
    throw new AiFileError(head.includes("%!PS")
      ? "This is an old-style Illustrator file. Open it in Illustrator, Save As .ai with \"Create PDF Compatible File\" ticked, and upload it again."
      : "This is not a readable AI or PDF file.");
  }
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(file), disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, no) => { timer = setTimeout(() => no(new AiFileError("This file is too complex to read. Simplify it in Illustrator and try again.")), TIME_LIMIT_MS); });
  try {
    return await Promise.race([read(task, pdfjs.OPS), limit]);
  } catch (e) {
    if ((e as Error)?.name === "PasswordException") throw new AiFileError("This file is password protected. Remove the password in Illustrator and upload it again.");
    if (e instanceof AiFileError) throw e;
    console.error("[illustrator] could not read a file:", e);
    throw new AiFileError("This file could not be read. Save it again from Illustrator with \"Create PDF Compatible File\" ticked.");
  } finally {
    clearTimeout(timer);
    await task.destroy().catch(() => {});
  }
}

async function read(task: any, OPS: Record<string, number>): Promise<AiResult> {
  const doc = await task.promise;
  const page = await doc.getPage(1);
  const [vx0, vy0, vx1, vy1] = page.view as number[];
  const pageBox: Box = { x0: 0, y0: 0, x1: vx1 - vx0, y1: vy1 - vy0 };
  const list = await page.getOperatorList();
  const layers = await doc.getOptionalContentConfig();
  const prefix = `ai${crypto.randomBytes(3).toString("hex")}`;

  const pageCtm: M = [1, 0, 0, -1, -vx0, vy1];
  const gradients = new Map<string, { id: string; def: string; average: Rgb; stops: string[] }>();
  /** A PDF gradient as an SVG one, in page coordinates. Null for kinds SVG cannot express (mesh). */
  const gradient = (objId: string, m: M) => {
    const key = objId + m.join(",");
    if (gradients.has(key)) return gradients.get(key)!;
    if (!page.objs.has(objId)) return null;
    const ir = page.objs.get(objId) as [string, string, unknown, [number, string][], number[], number[], number | null, number | null];
    if (ir?.[0] !== "RadialAxial" || !ir[3]?.length) return null;
    const [, type, , stops, p0, p1, r0, r1] = ir;
    const id = `${prefix}g${gradients.size + 1}`;
    const where = type === "axial"
      ? `x1="${num(p0[0])}" y1="${num(p0[1])}" x2="${num(p1[0])}" y2="${num(p1[1])}"`
      : `cx="${num(p1[0])}" cy="${num(p1[1])}" r="${num(Math.max(r0 ?? 0, r1 ?? 0))}"`;
    const tag = type === "axial" ? "linearGradient" : "radialGradient";
    const body = stops.map(([o, c]) => `<stop offset="${num(o)}" stop-color="${c}"/>`).join("");
    const rgbs = stops.map(([, c]) => rgbOf(c));
    const average = [0, 1, 2].map((i) => rgbs.reduce((a, c) => a + c[i], 0) / rgbs.length) as Rgb;
    const g = { id, def: `<${tag} id="${id}" gradientUnits="userSpaceOnUse" gradientTransform="matrix(${m.map(num).join(" ")})" ${where}>${body}</${tag}>`, average, stops: stops.map(([, c]) => c) };
    gradients.set(key, g);
    return g;
  };
  let st: State = { ctm: pageCtm, fill: [0, 0, 0], stroke: [0, 0, 0], fillA: 1, strokeA: 1, fillGrad: null, strokeGrad: null, width: 1, cap: 0, join: 0, dash: [], clips: [], clipBox: null };
  const stack: State[] = [];
  const shapes: Shape[] = [];
  const clipDefs = new Map<string, Clip>();
  let clipSeq = 0, images = 0, text = 0;
  // (not clipped to the artboard: a design that runs past its edge is still the whole design)
  // the path being built, already in page coordinates
  let d: string[] = [], box: Box | null = null, segments = 0, cx = 0, cy = 0;
  let pendingClip: "nonzero" | "evenodd" | null = null;
  // marked-content nesting, and how many of those levels are hidden layers
  const marks: boolean[] = [];
  let hidden = 0;

  const pt = (x: number, y: number) => {
    const m = st.ctm, px = m[0] * x + m[2] * y + m[4], py = m[1] * x + m[3] * y + m[5];
    box = box ? { x0: Math.min(box.x0, px), y0: Math.min(box.y0, py), x1: Math.max(box.x1, px), y1: Math.max(box.y1, py) } : { x0: px, y0: py, x1: px, y1: py };
    return `${num(px)} ${num(py)}`;
  };
  const build = (ops: ArrayLike<number>, a: ArrayLike<number>) => {
    let i = 0;
    for (let k = 0; k < ops.length; k++) {
      const op = ops[k];
      segments++;
      if (op === OPS.moveTo) { cx = a[i++]; cy = a[i++]; d.push(`M${pt(cx, cy)}`); }
      else if (op === OPS.lineTo) { cx = a[i++]; cy = a[i++]; d.push(`L${pt(cx, cy)}`); }
      else if (op === OPS.curveTo) { const p = [a[i++], a[i++], a[i++], a[i++], a[i++], a[i++]]; d.push(`C${pt(p[0], p[1])} ${pt(p[2], p[3])} ${pt(p[4], p[5])}`); cx = p[4]; cy = p[5]; }
      else if (op === OPS.curveTo2) { const p = [a[i++], a[i++], a[i++], a[i++]]; d.push(`C${pt(cx, cy)} ${pt(p[0], p[1])} ${pt(p[2], p[3])}`); cx = p[2]; cy = p[3]; }
      else if (op === OPS.curveTo3) { const p = [a[i++], a[i++], a[i++], a[i++]]; d.push(`C${pt(p[0], p[1])} ${pt(p[2], p[3])} ${pt(p[2], p[3])}`); cx = p[2]; cy = p[3]; }
      else if (op === OPS.closePath) d.push("Z");
      else if (op === OPS.rectangle) {
        const [x, y, w, h] = [a[i++], a[i++], a[i++], a[i++]];
        d.push(`M${pt(x, y)}L${pt(x + w, y)}L${pt(x + w, y + h)}L${pt(x, y + h)}Z`);
        cx = x; cy = y;
      }
    }
  };
  const add = (stroke: boolean, evenOdd: boolean, close: boolean) => {
    if (hidden || !d.length || !box) return;
    if ((stroke ? st.strokeA : st.fillA) <= 0.01) return;
    if (shapes.length >= MAX_SHAPES) throw new AiFileError("This file has too many shapes. Simplify it in Illustrator and try again.");
    const width = stroke ? Math.max(st.width * scaleOf(st.ctm), Math.max(pageBox.x1, pageBox.y1) / 1500) : 0;
    const grown = { x0: box.x0 - width / 2, y0: box.y0 - width / 2, x1: box.x1 + width / 2, y1: box.y1 + width / 2 };
    const seen = meet(grown, st.clipBox);
    if (!seen) return;
    shapes.push({
      d: d.join("") + (close ? "Z" : ""), stroke, evenOdd, width, cap: st.cap, join: st.join,
      dash: st.dash.map((v) => v * scaleOf(st.ctm)), light: isLight(stroke ? st.stroke : st.fill), clips: st.clips, box: seen, simple: segments <= 6,
      paint: (stroke ? st.strokeGrad : st.fillGrad) ? `url(#${stroke ? st.strokeGrad : st.fillGrad})` : hexOf(stroke ? st.stroke : st.fill),
      alpha: stroke ? st.strokeA : st.fillA, rgb: stroke ? st.stroke : st.fill,
    });
  };
  /** A paint operator ends the path: draw it, then apply a clip that was waiting for it. */
  const finish = () => {
    if (pendingClip && d.length && box) {
      const c: Clip = { id: `${prefix}c${++clipSeq}`, d: d.join(""), evenOdd: pendingClip === "evenodd" };
      clipDefs.set(c.id, c);
      st = { ...st, clips: [...st.clips, c], clipBox: meet(box, st.clipBox) ?? { x0: 0, y0: 0, x1: 0, y1: 0 } };
    }
    pendingClip = null; d = []; box = null; segments = 0;
  };

  const IMAGE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup]);
  const TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const a = list.argsArray[i] as any[];
    if (fn === OPS.save) stack.push(st);
    else if (fn === OPS.restore) st = stack.pop() ?? st;
    else if (fn === OPS.transform) st = { ...st, ctm: mul(st.ctm, a as unknown as M) };
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(st); if (a[0]) st = { ...st, ctm: mul(st.ctm, Array.from(a[0]) as M) }; }
    else if (fn === OPS.paintFormXObjectEnd) st = stack.pop() ?? st;
    else if (fn === OPS.setLineWidth) st = { ...st, width: a[0] };
    else if (fn === OPS.setLineCap) st = { ...st, cap: a[0] };
    else if (fn === OPS.setLineJoin) st = { ...st, join: a[0] };
    else if (fn === OPS.setDash) st = { ...st, dash: Array.from((a[0] ?? []) as number[]) };
    else if (fn === OPS.setFillRGBColor) st = { ...st, fill: toRgb(a), fillGrad: null };
    else if (fn === OPS.setStrokeRGBColor) st = { ...st, stroke: toRgb(a), strokeGrad: null };
    // a gradient or pattern is treated as ink
    else if (fn === OPS.setFillColorN) {
      const g = a[0] === "Shading" ? gradient(a[1], a[2] ? mul(pageCtm, Array.from(a[2]) as M) : pageCtm) : null;
      st = { ...st, fill: g?.average ?? [0, 0, 0], fillGrad: g?.id ?? null };
    }
    else if (fn === OPS.setStrokeColorN) {
      const g = a[0] === "Shading" ? gradient(a[1], a[2] ? mul(pageCtm, Array.from(a[2]) as M) : pageCtm) : null;
      st = { ...st, stroke: g?.average ?? [0, 0, 0], strokeGrad: g?.id ?? null };
    }
    else if (fn === OPS.setGState) {
      for (const [k, v] of (a[0] ?? []) as [string, number][]) {
        if (k === "ca") st = { ...st, fillA: v };
        else if (k === "CA") st = { ...st, strokeA: v };
        else if (k === "LW") st = { ...st, width: v };
        else if (k === "LC") st = { ...st, cap: v };
        else if (k === "LJ") st = { ...st, join: v };
      }
    }
    else if (fn === OPS.constructPath) build(a[0], a[1]);
    else if (fn === OPS.clip) pendingClip = "nonzero";
    else if (fn === OPS.eoClip) pendingClip = "evenodd";
    else if (fn === OPS.fill) { add(false, false, false); finish(); }
    else if (fn === OPS.eoFill) { add(false, true, false); finish(); }
    else if (fn === OPS.stroke) { add(true, false, false); finish(); }
    else if (fn === OPS.closeStroke) { add(true, false, true); finish(); }
    else if (fn === OPS.fillStroke) { add(false, false, false); add(true, false, false); finish(); }
    else if (fn === OPS.eoFillStroke) { add(false, true, false); add(true, false, false); finish(); }
    else if (fn === OPS.closeFillStroke) { add(false, false, true); add(true, false, true); finish(); }
    else if (fn === OPS.closeEOFillStroke) { add(false, true, true); add(true, false, true); finish(); }
    else if (fn === OPS.endPath) finish();
    else if (fn === OPS.shadingFill && !hidden) {
      // a gradient fills whatever is clipped at that moment
      const b = st.clipBox ?? pageBox;
      const g = gradient(a[0], st.ctm);
      shapes.push({ d: `M${num(b.x0)} ${num(b.y0)}H${num(b.x1)}V${num(b.y1)}H${num(b.x0)}Z`, stroke: false, evenOdd: false, width: 0, cap: 0, join: 0, dash: [], light: false, clips: st.clips, box: b, simple: false, paint: g ? `url(#${g.id})` : "#000000", alpha: st.fillA, rgb: g?.average ?? [0, 0, 0] });
    }
    else if (fn === OPS.beginMarkedContent) marks.push(false);
    else if (fn === OPS.beginMarkedContentProps) {
      const off = a[0] === "OC" && !!a[1] && !layers.isVisible(a[1]);
      marks.push(off);
      if (off) hidden++;
    }
    else if (fn === OPS.endMarkedContent) { if (marks.pop()) hidden--; }
    else if (!hidden && IMAGE.has(fn)) images++;
    else if (!hidden && TEXT.has(fn)) text++;
  }

  const warnings: string[] = [];
  if (doc.numPages > 1) warnings.push(`This file has ${doc.numPages} artboards. Only the first one was used.`);
  if (images) warnings.push("Photos inside the file were left out: only vector shapes become carving.");
  if (text) warnings.push("Live text was left out. In Illustrator use Type > Create Outlines, then upload again.");

  // A full-artboard rectangle at the back is the paper, not the carving.
  let art = shapes;
  let invert = false;
  let colourPaper = false;
  const area = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0);
  const first = art[0];
  if (first && !first.stroke && first.simple && !first.clips.length && area(first.box) >= area(pageBox) * 0.9) {
    invert = !first.light;
    colourPaper = isColoured(first.rgb) || first.paint.startsWith("url(");
    art = art.slice(1);
  }
  const ink = (s: Shape) => (invert ? s.light : !s.light);
  // white artwork with nothing dark under it: the white is the drawing
  if (art.length && !art.some(ink)) invert = !invert;
  if (!art.some(ink)) {
    throw new AiFileError(text || images
      ? "No vector shapes were found. Outline the text (Type > Create Outlines) or draw the design as vector shapes, then upload again."
      : "No drawing was found. Save it again from Illustrator with \"Create PDF Compatible File\" ticked.");
  }

  // The drawing's edges come from ink only, so the carving fills the door panel.
  const b = art.filter(ink).reduce<Box>((m, s) => ({ x0: Math.min(m.x0, s.box.x0), y0: Math.min(m.y0, s.box.y0), x1: Math.max(m.x1, s.box.x1), y1: Math.max(m.y1, s.box.y1) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const viewBox = `${num(b.x0)} ${num(b.y0)} ${num(b.x1 - b.x0)} ${num(b.y1 - b.y0)}`;

  /** A white shape only matters if it lies over ink drawn before it. */
  let cuts = false;
  const under: Shape[] = [];
  for (const s of art) {
    if (ink(s)) under.push(s);
    else if (under.some((u) => overlap(u.box, s.box))) { cuts = true; break; }
  }
  const draw = (s: Shape, colour: string, see = 1) => {
    const op = see < 0.995 ? ` ${s.stroke ? "stroke" : "fill"}-opacity="${num(see)}"` : "";
    const shape = s.stroke
      ? `<path d="${s.d}"${op} fill="none" stroke="${colour}" stroke-width="${num(s.width)}" stroke-linecap="${["butt", "round", "square"][s.cap] ?? "butt"}" stroke-linejoin="${["miter", "round", "bevel"][s.join] ?? "miter"}"${s.dash.length ? ` stroke-dasharray="${s.dash.map(num).join(" ")}"` : ""}/>`
      : `<path d="${s.d}"${op} fill="${colour}"${s.evenOdd ? ' fill-rule="evenodd"' : ""}/>`;
    return s.clips.reduceRight((inner, c) => `<g clip-path="url(#${c.id})">${inner}</g>`, shape);
  };
  const used = new Set((cuts ? art : art.filter(ink)).flatMap((s) => s.clips.map((c) => c.id)));
  const clips = [...clipDefs.values()].filter((c) => used.has(c.id))
    .map((c) => `<clipPath id="${c.id}"><path d="${c.d}"${c.evenOdd ? ' clip-rule="evenodd"' : ""}/></clipPath>`).join("");
  // Painted in the file's order into a mask, so white over black cuts and black over white shows again.
  const body = cuts
    ? `<defs>${clips}<mask id="${prefix}m">${art.map((s) => draw(s, ink(s) ? "#fff" : "#000")).join("")}</mask></defs><rect x="${num(b.x0)}" y="${num(b.y0)}" width="${num(b.x1 - b.x0)}" height="${num(b.y1 - b.y0)}" fill="currentColor" mask="url(#${prefix}m)"/>`
    : `${clips ? `<defs>${clips}</defs>` : ""}${art.filter(ink).map((s) => draw(s, "currentColor")).join("")}`;

  const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`);
  if (!svg) throw new AiFileError("This drawing is too large to use as a carving. Simplify it in Illustrator (Object > Path > Simplify) and try again.");

  // The same drawing in the file's own colours, when it has any: a coloured panel behind it stays.
  const coloured = shapes.filter((s) => s.paint.startsWith("url(") || isColoured(s.rgb));
  let colourSvg: string | undefined, colours: string[] | undefined;
  if (coloured.length) {
    const all = colourPaper ? shapes : art;
    const cb = all.reduce<Box>((m, s) => ({ x0: Math.min(m.x0, s.box.x0), y0: Math.min(m.y0, s.box.y0), x1: Math.max(m.x1, s.box.x1), y1: Math.max(m.y1, s.box.y1) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    const ids = new Set(all.flatMap((s) => s.clips.map((c) => c.id)));
    const cdefs = [...clipDefs.values()].filter((c) => ids.has(c.id)).map((c) => `<clipPath id="${c.id}"><path d="${c.d}"${c.evenOdd ? ' clip-rule="evenodd"' : ""}/></clipPath>`).join("");
    const gdefs = [...gradients.values()].filter((g) => all.some((s) => s.paint === `url(#${g.id})`)).map((g) => g.def).join("");
    colourSvg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(cb.x0)} ${num(cb.y0)} ${num(cb.x1 - cb.x0)} ${num(cb.y1 - cb.y0)}"><defs>${cdefs}${gdefs}</defs>${all.map((s) => draw(s, s.paint, s.alpha)).join("")}</svg>`) ?? undefined;
    const seen = new Map<string, number>();
    for (const s of all) for (const c of s.paint.startsWith("url(") ? [...gradients.values()].find((g) => s.paint === `url(#${g.id})`)?.stops ?? [] : [hexOf(s.rgb)]) seen.set(c, (seen.get(c) ?? 0) + 1);
    colours = [...seen.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([c]) => c);
  }
  return { svg, shapes: art.filter(ink).length, warnings, ...(colourSvg ? { colourSvg, colours } : {}) };
}
