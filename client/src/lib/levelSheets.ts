import type { Design, DocumentationMetadata, DocumentationView } from "../types";
import { cadLevels, cadObjects } from "./cadModel";
import { projectCadDocumentation } from "./cadDocumentationProjection";

// Supplement the existing set. Never rename a view, redirect an existing sheet,
// or infer level membership from the elevation of an unhosted element.
export function missingLevelPlans(design: Design, docs: DocumentationMetadata) {
  const used = new Set(docs.sheets.flatMap(sheet => sheet.viewIds));
  const hosted = new Set(cadObjects(design).filter(d => d.visible !== false).map(d => d.family?.levelId));
  return cadLevels(design).filter(level => hosted.has(level.id) && !docs.views.some(view =>
    view.kind === "plan" && view.visible && view.levelId === level.id && used.has(view.id)));
}

export function addLevelPlans(design: Design, docs: DocumentationMetadata): DocumentationMetadata {
  const views = [...docs.views], sheets = [...docs.sheets];
  const numbers = new Set(sheets.map(s => s.number.trim().toUpperCase()));
  let next = 101;
  for (const level of missingLevelPlans(design, docs)) {
    let view = views.find(v => v.kind === "plan" && v.levelId === level.id && v.visible);
    if (!view) {
      view = { id: crypto.randomUUID(), kind: "plan", name: level.name + " plan", orientation: "north", visible: true, scale: "1:100", levelId: level.id };
      views.push(view);
    }
    if (!projectCadDocumentation(design, view).includedObjectIds.length) throw new Error("No supported plan geometry for " + level.name);
    while (numbers.has("A-" + next)) next++;
    sheets.push({ id: crypto.randomUUID(), name: view.name, number: "A-" + next++, viewIds: [view.id] });
  }
  return { ...docs, sheets, views };
}

// Only suggest a cut. Applying it requires the user's explicit selection.
export function centreSection(design: Design, view: DocumentationView): DocumentationView | null {
  if (view.kind !== "section" || view.section) return null;
  const orientation = view.orientation === "custom" ? "north" : view.orientation;
  const axis = orientation === "east" || orientation === "west" ? "x" : "z";
  const bounds = projectCadDocumentation(design, {kind:"plan", orientation:"north", levelId:view.levelId}).geometryBounds;
  if (!bounds) return null;
  const centre = axis === "x" ? (bounds.minX + bounds.maxX) / 2 : -(bounds.minY + bounds.maxY) / 2;
  const candidate: DocumentationView = { ...view, orientation, section: { axis, offsetM: Number(centre.toFixed(6)) } };
  return projectCadDocumentation(design, candidate).includedObjectIds.length ? candidate : null;
}
