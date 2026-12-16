import type { MeshClash } from "./meshClash";

export interface FindingGroup {
  key: string;
  ids: [string, string];
  kind: MeshClash["kind"];
  findings: MeshClash[];
}

// A single wall can generate many meshes around openings. Keep every piece of
// evidence but present each unordered source pair once per finding type.
export function coordinationGroups(clashes: readonly MeshClash[]) {
  const groups = new Map<string, FindingGroup>();
  for (const clash of clashes) {
    const ids: [string, string] = clash.a <= clash.b ? [clash.a, clash.b] : [clash.b, clash.a];
    const key = JSON.stringify([clash.kind, ...ids]);
    let group = groups.get(key);
    if (!group) {
      group = { key, ids, kind: clash.kind, findings: [] };
      groups.set(key, group);
    }
    group.findings.push(clash);
  }
  const order = { "solid-containment": 0, "surface-intersection": 1, "coplanar-contact": 2 };
  return [...groups.values()].sort((x, y) => order[x.kind] - order[y.kind]);
}
