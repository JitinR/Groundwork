import type { Design } from "../types";
import { buildIfcStep, validateIfcRoundTrip } from "./bim";
import { cadObjects, cadQuantities, validateDocument } from "./cadModel";
import { compareDrawing, layoutChanges, type LocalVersion } from "./localDrawing";
import { buildSavedReviewFiles } from "./reviewPackage";

function takeoff(design: Design) {
  const quantities = cadQuantities(design);
  return {
    wallLengthM: quantities.filter(row => row.kind === "wall").reduce((n, row) => n + row.lengthM, 0),
    slabFootprintM2: quantities.filter(row => row.kind === "slab").reduce((n, row) => n + row.areaM2, 0),
  };
}

export async function optionPackage(version: LocalVersion, working: Design) {
  // Snapshot both options before any asynchronous work so edits cannot mix revisions.
  const a = structuredClone(version.design), b = structuredClone(working);
  validateDocument(a);
  validateDocument(b);
  const now = Date.now();
  const outputs: { name: string; content: string | Uint8Array }[] = [];
  async function option(design: Design, stem: string, title: string, time: number) {
    const revision = design.cad?.revision ?? 0;
    const ifc = buildIfcStep(design);
    const check = validateIfcRoundTrip(design, ifc);
    if (!check.valid) throw new Error("IFC validation failed for " + title + ". Resolve the exchange warnings first.");
    const { artifacts, manifest } = await buildSavedReviewFiles({
      design, name: title, revision, updatedAt: Math.floor(time / 1000),
    }, stem);
    for (const file of artifacts) outputs.push({ name: file.name, content: typeof file.content === "string" ? file.content : new Uint8Array(await file.content.arrayBuffer()) });
    outputs.push({ name: stem + ".ifc", content: ifc });
    return { title, modelRevision: revision, captured: new Date(time).toISOString(), quantities: takeoff(design),
      pdfWarnings: manifest.reviewWarnings, dxfWarnings: manifest.dxf.warnings, ifcEntities: check.parsedEntities };
  }
  const before = await option(a, "A", "A - " + version.name, version.createdAt);
  const after = await option(b, "B", "B - Working drawing", now);
  const summary = compareDrawing(a, b);
  const oldItems = new Map(cadObjects(a).map(item => [item.id, item]));
  const newItems = new Map(cadObjects(b).map(item => [item.id, item]));
  const changes: string[] = [];
  for (const id of new Set([...oldItems.keys(), ...newItems.keys()])) {
    const old = oldItems.get(id), next = newItems.get(id);
    if (JSON.stringify(old) === JSON.stringify(next)) continue;
    const title = (next?.label || old?.label || next?.kind || old?.kind || "Object").replace(/[\r\n]/g, " ");
    changes.push((!old ? "Added" : !next ? "Removed" : "Edited") + "  " + title + "  [" + id + "]");
  }
  const layout = layoutChanges(a,b).map(line=>line.replace(/[\r\n]/g," "));
  const scope = "Local design comparison only. No approval or cloud revision is implied. DXF in mm, IFC in metres. Check PDF scale at 100%. Lengths include openings. Slab footprints may overlap. Counts cover authored CAD objects, including hidden objects.";
  const report = [
    "GROUNDWORK   /   OPTION COMPARISON", "", scope, "",
    ...[before, after].flatMap(item => [item.title, item.captured,
      "Wall length   " + item.quantities.wallLengthM.toFixed(3) + " m",
      "Slab footprint   " + item.quantities.slabFootprintM2.toFixed(3) + " m²",
      ...item.pdfWarnings.map(note => "PDF   " + note), ...item.dxfWarnings.map(note => "DXF   " + note), ""]),
    "CAD OBJECT CHANGES FROM A TO B", ...changes.length ? changes : ["No object changes."],
    "", "WALL MOVES AND FURNITURE FROM A TO B", ...layout,
    "Furniture changes are listed separately from CAD counts. Confirm furniture coverage in each format.",
    "", "IFC is a coordination export. Check approximations and omitted geometry with the receiving practice.",
  ].join("\n");
  outputs.push({ name: "comparison.txt", content: report });
  const files = await Promise.all(outputs.map(async file => {
    const bytes = typeof file.content === "string" ? new TextEncoder().encode(file.content) : new Uint8Array(file.content);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return { name: file.name, bytes: bytes.length, sha256: Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") };
  }));
  outputs.push({ name: "manifest.json", content: JSON.stringify({ version: 1, scope, before, after, summary, layout, files }, null, 2) });
  return outputs;
}
