/**
 * Where a carving sits on the door, kept inside the drawing itself as class names on its <svg>.
 * So the size and position set while uploading are the ones every later screen, order and print
 * shows. Older drawings carry none of this and stay exactly where they always were.
 *
 *   nk-auto   keep clear of the door handle
 *   nk-s1.1   size, nk-x0.05 across, nk-y-0.1 up or down (fractions of the leaf)
 *   nk-same   on a double door the right leaf reads the same way instead of mirrored
 *   nk-fill   stretched to the leaf's own shape (a photo of a whole door), whatever the photo's proportions
 *   nk-double the design is of a pair of doors: a double door takes its left half on the left leaf and
 *             its right half on the right; a single door takes one half
 */
export type Leaves = "single" | "double";
export type Placement = { scale: number; dx: number; dy: number; same: boolean; fill?: boolean; leaves?: Leaves };

/**
 * Is a traced door a single door or a pair? A single leaf is tall and narrow (width about 0.35 to
 * 0.55 of its height); a pair of doors is close to square (about 0.7 to 1.1). The line is drawn at
 * 0.62. Only a photo of a door is judged this way: a logo or a pattern is one design for one door.
 */
export function guessLeaves(svg: string, kind: string): Leaves {
  if (kind !== "DOOR") return "single";
  const vb = /viewBox\s*=\s*"([^"]+)"/i.exec(svg)?.[1].trim().split(/[\s,]+/).map(Number);
  if (!vb || vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) return "single";
  return vb[2] / vb[3] >= 0.62 ? "double" : "single";
}

export const DEFAULT_PLACEMENT: Placement = { scale: 1, dx: 0, dy: 0, same: false };

export function withPlacement(svg: string, p: Placement) {
  const open = /^\s*<svg\b[^>]*>/i.exec(svg);
  if (!open) return svg;
  const tokens = ["nk-auto"];
  if (p.scale !== 1) tokens.push(`nk-s${+p.scale.toFixed(3)}`);
  if (p.dx) tokens.push(`nk-x${+p.dx.toFixed(3)}`);
  if (p.dy) tokens.push(`nk-y${+p.dy.toFixed(3)}`);
  if (p.same) tokens.push("nk-same");
  if (p.fill) tokens.push("nk-fill");
  if (p.leaves === "double") tokens.push("nk-double");
  const tag = open[0].replace(/\sclass\s*=\s*"[^"]*"/i, "").replace(/^(\s*<svg)\b/i, `$1 class="${tokens.join(" ")}"`);
  return tag + svg.slice(open[0].length);
}
