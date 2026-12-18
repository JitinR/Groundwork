export type PlanPoint = { x: number; z: number };
export function planDistance(a: PlanPoint, b: PlanPoint) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}
