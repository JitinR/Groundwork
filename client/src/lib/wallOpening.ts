import type { DraftElement } from "../types";
type Opening = NonNullable<DraftElement["openings"]>[number];

export function nextWallOpening(kind: Opening["kind"], width:number, height:number, existing: Opening[] = []): Opening | null {
  const widthM = Math.min(kind === "window" ? 1.2 : .9, width * .5);
  const sillM = kind === "window" ? Math.min(.9, height * .35) : 0;
  const heightM = Math.min(kind === "window" ? 1.2 : 2.1, height * .8 - sillM);
  const occupied = existing.filter(o => o.sillM < sillM + heightM && o.sillM + o.heightM > sillM);
  const candidates = [0, ...occupied.flatMap(o => {
    const delta = (o.widthM + widthM) / 2 + .1;
    return [o.offsetM + delta, o.offsetM - delta];
  })].sort((a,b) => Math.abs(a)-Math.abs(b));
  const offsetM = candidates.find(x => Math.abs(x) + widthM/2 <= width/2 &&
    occupied.every(o => Math.abs(o.offsetM - x) >= (widthM + o.widthM)/2));
  if (offsetM === undefined || widthM < .01 || heightM < .01) return null;
  return { id: crypto.randomUUID(), kind, widthM, heightM, offsetM, sillM };
}
