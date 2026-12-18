import { boundsOf, type Bounds3, type GeometryMesh, type Vec3 } from "./meshGeometry";
import type { MeshClash } from "./meshClash";

// Deliberately narrow proxy test. Oblique, multi-part and non-box shapes stay in review.
function box(mesh: GeometryMesh): Bounds3 | undefined {
  if (mesh.positions.length !== 24 || mesh.indices.length !== 36) return;
  const pts = Array.from({ length: 8 }, (_, i) => mesh.positions.slice(3*i,3*i+3) as Vec3);
  const { min, max } = boundsOf(pts);
  if (min.some((v,i) => max[i]-v < 1e-8) || new Set(pts.map(v => v.join(","))).size !== 8 ||
      pts.some(p => p.some((v,i) => v !== min[i] && v !== max[i]))) return;
  const faces = new Map<string, Set<number>>();
  for (let i=0;i<36;i+=3) {
    const tri = mesh.indices.slice(i,i+3);
    const axis = min.findIndex((_,j) => tri.every(k => pts[k][j] === pts[tri[0]][j]));
    if (axis < 0 || new Set(tri).size !== 3) return;
    const key = axis + "/" + pts[tri[0]][axis];
    const vertices = faces.get(key) ?? new Set<number>();
    tri.forEach(v => vertices.add(v));
    faces.set(key, vertices);
  }
  if (faces.size === 6 && [...faces.values()].every(f => f.size === 4)) return { min, max };
}

export interface OpeningContact extends MeshClash {
  relationship: "host-opening" | "opening-fill" | "host-fill";
  openingMesh: string;
}
export function splitOpeningContacts(meshes: GeometryMesh[], clashes: MeshClash[], tolerance: number) {
  const byId = new Map(meshes.map(mesh => [mesh.id,mesh]));
  const key = (a:string,b:string) => JSON.stringify(a < b ? [a,b] : [b,a]);
  const relations = new Map<string, Pick<OpeningContact, "relationship"|"openingMesh">>();
  const uses = new Map<string, number>();
  for (const m of meshes) if (m.opening?.fillId) uses.set(m.opening.fillId, (uses.get(m.opening.fillId) ?? 0)+1);
  const eps = Math.min(tolerance, 1e-5);
  const contains = (outer: Bounds3, inner: Bounds3) => outer.min.every((v,i) => v <= inner.min[i]+eps && outer.max[i]+eps >= inner.max[i]);
  for (const m of meshes) {
    if (!m.opening) continue;
    const host = byId.get(m.opening.hostId), fill = byId.get(m.opening.fillId ?? "");
    if (!host || host === m || host.opening) continue;
    const h = box(host), cut = box(m);
    if (!h || !cut || !contains(h,cut)) continue;
    const axis = h.max[0]-h.min[0] < h.max[2]-h.min[2] ? 0 : 2;
    if (Math.abs(h.min[axis]-cut.min[axis]) > eps || Math.abs(h.max[axis]-cut.max[axis]) > eps) continue;
    relations.set(key(host.id,m.id), {relationship:"host-opening", openingMesh:m.id});
    if (!fill || fill === host || fill.opening || uses.get(fill.id) !== 1) continue;
    const fitted = box(fill);
    if (!fitted || !contains(cut,fitted)) continue;
    relations.set(key(m.id,fill.id), {relationship:"opening-fill",openingMesh:m.id});
    relations.set(key(host.id,fill.id), {relationship:"host-fill",openingMesh:m.id});
  }
  const openingContacts: OpeningContact[] = [], remaining: MeshClash[] = [];
  for (const clash of clashes) {
    const link = relations.get(key(clash.meshA,clash.meshB));
    if (link) openingContacts.push({...clash,...link});
    else remaining.push(clash);
  }
  return { openingContacts, clashes: remaining };
}
