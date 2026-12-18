import type { IfcDocument, IfcProduct } from "./ifcGeometry";
import type { GeometryMesh } from "./meshGeometry";

// Follow actual STEP relations. Names and spatial proximity never establish ownership.
export function openingLinks(doc: IfcDocument, meshId: (p: IfcProduct) => string) {
  const products = new Map(doc.products.map(p => [p.stepId, p]));
  const hosts = new Map<number, number>(), fills = new Map<number, number>();
  const unique = (map: Map<number, number>, id: number, other: number) =>
    map.set(id, map.has(id) ? -1 : other);
  for (const { type, args } of doc.entities.values()) {
    const a = args[4], b = args[5];
    if (!a || typeof a !== "object" || !("ref" in a) || !b || typeof b !== "object" || !("ref" in b)) continue;
    if (type === "IFCRELVOIDSELEMENT") unique(hosts, b.ref, a.ref);
    if (type === "IFCRELFILLSELEMENT") unique(fills, a.ref, b.ref);
  }
  const links = new Map<number, NonNullable<GeometryMesh["opening"]>>();
  for (const [id, hostId] of hosts) {
    const host = products.get(hostId), opening = products.get(id), fill = products.get(fills.get(id) ?? -1);
    if (opening?.type !== "IFCOPENINGELEMENT" || opening.meshes.length !== 1 ||
        !host || !["IFCWALL","IFCWALLSTANDARDCASE"].includes(host.type) || host.meshes.length !== 1) continue;
    const fillId = fill && ["IFCWINDOW","IFCDOOR"].includes(fill.type) && fill.meshes.length === 1 ? meshId(fill) : undefined;
    links.set(id, { hostId: meshId(host), fillId });
  }
  return links;
}
