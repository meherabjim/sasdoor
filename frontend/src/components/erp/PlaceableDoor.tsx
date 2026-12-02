"use client";

import { useMemo, useRef, useState } from "react";
import type { Placement } from "@/lib/nokshi/placement";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const N = require("@/lib/nokshi/render.js");

type Box = { x: number; y: number; w: number; h: number };
type Leaf = { x: number; y: number; w: number; h: number; fullW: number };
type Drag = { mode: "move" | "size"; px: number; py: number; start: Placement; box: Box; mirrored: boolean; cx: number; cy: number; dist: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;
const MIN_SIZE = 0.2;

/**
 * The door with its carving, which can be picked up by hand: drag it anywhere on the door, pull a
 * corner to make it bigger or smaller, or use the arrow keys and + / -. On a double door either
 * leaf can be held and the other follows. It can never leave the door.
 */
export function PlaceableDoor({ type, heightFt, widthFt, doorHex, svg, ornHex, place, onChange, className = "" }: {
  type: "SINGLE" | "DOUBLE"; heightFt: number; widthFt: number; doorHex: string; svg: string | null; ornHex: string;
  place: Placement; onChange: (p: Placement) => void; className?: string;
}) {
  const out = useMemo(
    () => N.renderDoor({ type, heightFt, widthFt, doorHex, designKey: null, designSvg: svg, fit: null, ornHex, dims: false }) as { viewBox: string; svg: string; leaf: Leaf },
    [type, heightFt, widthFt, doorHex, svg, ornHex],
  );
  const box = useMemo(() => (svg ? (N.carvingBox({ type, heightFt, widthFt, designSvg: svg }) as Box | null) : null), [type, heightFt, widthFt, svg]);
  const root = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const [active, setActive] = useState(false);
  const leaf = out.leaf;

  const toDoor = (e: React.PointerEvent) => {
    const m = root.current?.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  /** The same position, moved by this much in leaf units, held inside the leaf. */
  const moved = (from: Placement, b: Box, du: number, dv: number): Placement => {
    const nx = clamp(b.x + du, Math.min(0, leaf.w - b.w), Math.max(0, leaf.w - b.w));
    const ny = clamp(b.y + dv, Math.min(0, leaf.h - b.h), Math.max(0, leaf.h - b.h));
    const dx = round(from.dx + (nx - b.x) / leaf.w);
    // a light snap to the middle of the door
    return { ...from, dx: Math.abs(dx) < 0.012 ? 0 : dx, dy: round(from.dy + (ny - b.y) / leaf.h) };
  };
  const sized = (from: Placement, b: Box, ratio: number): Placement => ({
    ...from, scale: round(clamp(from.scale * ratio, MIN_SIZE, from.scale * Math.min(leaf.w / b.w, leaf.h / b.h))),
  });

  const begin = (mode: Drag["mode"], mirrored: boolean) => (e: React.PointerEvent) => {
    if (!box) return;
    e.preventDefault(); e.stopPropagation();
    root.current?.setPointerCapture(e.pointerId);
    const p = toDoor(e);
    const left = mirrored ? leaf.x + leaf.fullW - box.x - box.w : leaf.x + box.x;
    const cx = left + box.w / 2, cy = leaf.y + box.y + box.h / 2;
    drag.current = { mode, px: p.x, py: p.y, start: place, box, mirrored, cx, cy, dist: Math.max(1, Math.hypot(p.x - cx, p.y - cy)) };
    setActive(true);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toDoor(e);
    onChange(d.mode === "move"
      ? moved(d.start, d.box, (p.x - d.px) * (d.mirrored ? -1 : 1), p.y - d.py)
      : sized(d.start, d.box, Math.hypot(p.x - d.cx, p.y - d.cy) / d.dist));
  };
  const end = () => { drag.current = null; setActive(false); };
  const onKey = (e: React.KeyboardEvent) => {
    if (!box) return;
    const step = (e.shiftKey ? 0.05 : 0.01);
    const go: Record<string, () => Placement> = {
      ArrowLeft: () => moved(place, box, -step * leaf.w, 0), ArrowRight: () => moved(place, box, step * leaf.w, 0),
      ArrowUp: () => moved(place, box, 0, -step * leaf.h), ArrowDown: () => moved(place, box, 0, step * leaf.h),
      "+": () => sized(place, box, 1.03), "=": () => sized(place, box, 1.03), "-": () => sized(place, box, 0.97),
    };
    if (go[e.key]) { e.preventDefault(); onChange(go[e.key]()); }
  };

  const dot = Math.max(4.5, leaf.w * 0.035);
  const frames = box ? [{ x: leaf.x + box.x, mirrored: false }, ...(type === "DOUBLE" ? [{ x: leaf.x + leaf.fullW - box.x - box.w, mirrored: true }] : [])] : [];
  const y = box ? leaf.y + box.y : 0;

  return (
    <svg ref={root} viewBox={out.viewBox} className={`select-none ${className}`} role="img" aria-label="Door preview. Drag the carving to move it." style={{ touchAction: "none" }}
      onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}>
      <g dangerouslySetInnerHTML={{ __html: out.svg }} />
      {active && place.dx === 0 && <line x1={leaf.x + leaf.w / 2} x2={leaf.x + leaf.w / 2} y1={leaf.y} y2={leaf.y + leaf.h} stroke="#c8963e" strokeWidth={1} strokeDasharray="4 3" pointerEvents="none" />}
      {box && frames.map((fr) => (
        <g key={String(fr.mirrored)}>
          <rect data-carving="move" x={fr.x} y={y} width={box.w} height={box.h} fill="transparent" stroke="#c8963e" strokeWidth={1.2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke"
            tabIndex={fr.mirrored ? -1 : 0} role="slider" aria-label="Carving position. Arrow keys move it, plus and minus resize it." aria-valuenow={Math.round(place.scale * 100)}
            style={{ cursor: active ? "grabbing" : "grab", outline: "none" }} onPointerDown={begin("move", fr.mirrored)} onKeyDown={onKey} />
          {[[fr.x, y, "nwse"], [fr.x + box.w, y, "nesw"], [fr.x, y + box.h, "nesw"], [fr.x + box.w, y + box.h, "nwse"]].map(([cx, cy, c]) => (
            <circle key={`${cx}-${cy}`} data-carving="size" cx={cx as number} cy={cy as number} r={dot} fill="#fff" stroke="#8a5a1c" strokeWidth={1.5} vectorEffect="non-scaling-stroke"
              style={{ cursor: `${c}-resize` }} onPointerDown={begin("size", fr.mirrored)} />
          ))}
        </g>
      ))}
    </svg>
  );
}
