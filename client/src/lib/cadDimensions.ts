export type Unit = "m" | "mm" | "ft";
export const factor = (unit: Unit) => unit === "mm" ? 1000 : unit === "ft" ? 1 / 0.3048 : 1;
export const dimension = (metres: number, unit: Unit) => String(Number((metres * factor(unit)).toFixed(4)));

type Box = { x: number; y: number; w: number; h: number };

// Coordinates are centres. Try the anchor first, then either side of it.
// Reserve the view cube and bottom strip on normal-sized canvases.
export function placeDimensions(anchors: Box[], width: number, height: number): Box[] {
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  const placed: Box[] = [];
  for (const box of anchors) {
    const { w, h } = box;
    if (!w || !h) { placed.push(box); continue; }
    const x = clamp(box.x, w / 2 + 4, width - w / 2 - 4);
    const top = h / 2 + 5;
    const bottom = height - top - (height > 180 ? 32 : 0);
    const y = clamp(box.y, top, bottom);
    const candidates = [0,1,-1,2,-2,3,-3].map(n => ({ x, y: clamp(y + n * (h+5), top, bottom) }));
    for (let row = top; row <= bottom; row += h + 5) candidates.push({ x: w / 2 + 4, y: row });
    const spot = candidates.find(p =>
      !(width > 210 && p.x + w / 2 > width - 100 && p.y - h / 2 < 125) &&
      placed.every(b => !b.w || Math.abs(b.x-p.x) >= (b.w+w)/2+3 || Math.abs(b.y-p.y) >= (b.h+h)/2+3)
    );
    placed.push({ w, h, ...(spot ?? { x, y }) });
  }
  return placed;
}
