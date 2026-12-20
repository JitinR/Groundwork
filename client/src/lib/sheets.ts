import type { Design, DimensionStyle, InfraDesign, CommunityDesign, DocumentationMetadata, DocumentationSheet, DocumentationView } from "../types";
import { computeTakeoff, type TakeoffItem } from "./takeoff";
import { computeInfraTakeoff, INFRA_LABELS } from "./infra";
import { amenityFootprint, landMeters, surfaceParkingBayLayout, towerMeters } from "./community";
import { documentationFor, documentationIssues } from "./documentation";
import { buildDocumentationSchedule, documentationInventory, scheduleCellText, type ScheduleResult } from "./documentationSchedule";
import { validateDesign } from "./compliance";
import { engineeringExchangeProvenance } from "./exchangeProvenance";
import { cadObjects, cadLevels } from "./cadModel";
import { clearZones, furnitureBox, planWarnings, studyStair, walls, type Footprint } from "./roomAssessment";
type DraftOpenings = NonNullable<import("../types").DraftElement["openings"]>;
import { projectCadDocumentation } from "./cadDocumentationProjection";
import { formatDimensionMetres, technicalGraphicsSettings } from "./technicalGraphics";

type PdfPage = string[];
const MAX_PAGES = 500;
const MAX_COMMANDS = 10_000;
const MAX_COMMAND_BYTES = 8 * 1024 * 1024;
const pageBudgets = new WeakMap<PdfPage, { bytes: number }>();
function command(page: PdfPage, value: string) {
  const budget = pageBudgets.get(page);
  if (!budget || page.length >= MAX_COMMANDS || value.length > 20_000 || budget.bytes + value.length + 1 > MAX_COMMAND_BYTES) throw new Error("The PDF exceeds the supported export size. Select fewer views, schedule fields or model rows.");
  budget.bytes += value.length + 1;
  page.push(value);
}
const diagramCount = (value: number, maximum: number) => Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.floor(value))) : 0;
const W = 792;
const H = 612;
const margin = 28;
const safe = (value: unknown) => String(value ?? "").replace(/[^\x20-\x7e]/g, "?");
const esc = (value: string) => safe(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const num = (value: number) => {
  if (!Number.isFinite(value) || Math.abs(value) > 1e8) throw new Error("A PDF diagram coordinate is outside the supported numeric range.");
  return value.toFixed(2).replace(/\.00$/, "");
};

function text(page: PdfPage, value: string, x: number, y: number, size = 9, bold = false) {
  command(page, `BT /F${bold ? 2 : 1} ${size} Tf ${num(x)} ${num(y)} Td (${esc(value)}) Tj ET`);
}
function line(page: PdfPage, x1: number, y1: number, x2: number, y2: number, gray = 0.35) {
  command(page, `${gray} G ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
}
function box(page: PdfPage, x: number, y: number, w: number, h: number, gray = 0.35) {
  command(page, `${gray} G ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
}
function circle(page: PdfPage, x: number, y: number, r: number, gray = 0.35) {
  const control = r * 0.5522847498;
  const point = (dx: number, dy: number) => `${num(x + dx)} ${num(y + dy)}`;
  command(page, [
    `${gray} G ${point(r, 0)} m`,
    `${point(r, control)} ${point(control, r)} ${point(0, r)} c`,
    `${point(-control, r)} ${point(-r, control)} ${point(-r, 0)} c`,
    `${point(-r, -control)} ${point(-control, -r)} ${point(0, -r)} c`,
    `${point(control, -r)} ${point(r, -control)} ${point(r, 0)} c S`,
  ].join(" "));
}
function fill(page: PdfPage, x: number, y: number, w: number, h: number, gray = 0.96) {
  command(page, `${gray} g ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f 0 g 0 G`);
}
function titleBlock(page: PdfPage, projectName: string, definition: DocumentationSheet, docs: DocumentationMetadata, continuation: number, view?: DocumentationView, classification = "SCHEMATIC / NOT TO SCALE / NOT FOR CONSTRUCTION") {
  box(page, margin, margin, W - margin * 2, H - margin * 2, 0.15);
  fill(page, margin + 12, H - 53, W - margin * 2 - 24, 18, 0.93);
  text(page, classification, margin + 18, H - 47, 9, true);
  line(page, margin, 58, W - margin, 58, 0.15);
  text(page, definition.titleBlock || docs.titleBlock || "GROUNDWORK DESIGN STUDIO", margin + 8, 42, 8, true);
  text(page, safe(projectName).toUpperCase(), 250, 42, 8, true);
  text(page, `${definition.number}${continuation > 1 ? ` / ${continuation}` : ""} | ${definition.name}`.slice(0, 40), W - 205, 42, 8, true);
  text(page, `${docs.projectNumber} | ${docs.client || "UNASSIGNED CLIENT"} | ${docs.issueDate}${view ? classification.startsWith("CAD SECTION") ? " | CAD SECTION" : classification.startsWith("MODEL PROJECTION") ? " | CAD PROJECTION" : " | SCHEMATIC VIEW" : ""}`.slice(0, 100), margin + 8, 67, 7, true);
  text(page, ("BY "+(docs.author || "UNASSIGNED")+" / "+docs.projectNumber+" / "+definition.number).slice(0,55), 345,67,7);
  text(page, docs.status === "issued" ? "ISSUED / REVIEW COPY" : docs.status.toUpperCase(), W - 115, 67, 7, true);
}

const POINTS_PER_METRE = 1000 * 72 / 25.4;
const CAD_DRAWING = { x: 66, y: 155, width: 660, height: 300 };
type CadProjection = ReturnType<typeof projectCadDocumentation>;
interface CadViewLayout { projection: CadProjection; denominator: number | null; pointsPerMetre: number; originX: number; originY: number; dimensionStyle: DimensionStyle; section?: DocumentationView["section"]; }

/** Scale is a physical paper ratio, never an implicit fit-to-page operation. */
function cadViewLayout(design: Design, view: DocumentationView): CadViewLayout {
  const projection = projectCadDocumentation(design, view);
  const label = view.scale.trim();
  const ratio = label.match(/^1\s*:\s*(\d+(?:\.\d+)?)$/);
  const denominator = /^NTS$/i.test(label) ? null : ratio ? Number(ratio[1]) : NaN;
  if (denominator !== null && (!Number.isFinite(denominator) || denominator < 1 || denominator > 1_000_000)) throw new Error(`${view.name}: enter a scale from 1:1 to 1:1000000, or NTS for an explicitly unscaled projection.`);
  const bounds = projection.bounds;
  const width = bounds ? bounds.maxX - bounds.minX : 0, height = bounds ? bounds.maxY - bounds.minY : 0;
  const pointsPerMetre = denominator === null ? Math.min(CAD_DRAWING.width / Math.max(width, 0.001), CAD_DRAWING.height / Math.max(height, 0.001)) : POINTS_PER_METRE / denominator;
  if (width * pointsPerMetre > CAD_DRAWING.width + 0.001 || height * pointsPerMetre > CAD_DRAWING.height + 0.001) {
    throw new Error(`${view.name}: the authored geometry does not fit the 233 x 106 mm drawing area at 1:${denominator}. Choose a larger scale denominator, a smaller level scope, or NTS. The drawing was not shrunk or clipped.`);
  }
  return { projection, denominator, pointsPerMetre, dimensionStyle: technicalGraphicsSettings(design.technicalGraphics).dimensionStyle, section: view.kind === "section" ? view.section : undefined,
    originX: CAD_DRAWING.x + (CAD_DRAWING.width - width * pointsPerMetre) / 2 - (bounds?.minX ?? 0) * pointsPerMetre,
    originY: CAD_DRAWING.y + (CAD_DRAWING.height - height * pointsPerMetre) / 2 - (bounds?.minY ?? 0) * pointsPerMetre };
}

function reviewOverlay(page: PdfPage, layout: CadViewLayout, design:Design, docs:DocumentationMetadata, view:DocumentationView){
  const {projection:p,pointsPerMetre:k,originX,originY}=layout;
  if(p.kind!=="plan" || !p.geometryBounds)return [] as string[];
  const datum=p.geometryBounds.minX;
  const included=new Set(p.includedObjectIds);
  const walls=cadObjects(design).filter(o=>o.kind==="wall" && included.has(o.id)).sort((a,b)=>a.x-b.x);
  const refs=walls.map(o=>(o.label||o.id)+" ["+o.id+"] | centre X "+((o.x-datum)*1000).toFixed(1)+" mm from projected minimum X");
  const basis=design.cad?.roomIntent;
  const heading=basis?"ORIGINAL ROOM "+basis.basis.toUpperCase()+" "+basis.widthMm+" x "+basis.depthMm+" mm":"ROOM BASIS UNCONFIRMED";
  const roomUse=docs.annotations.find(a=>a.tag==="ROOM"&&(!a.viewId||a.viewId===view.id))?.text||"USE UNASSIGNED";
  text(page,(heading+" | "+roomUse+" | MODEL r"+(design.cad?.revision??0)).slice(0,94),300,114,7,true);
  const centre=walls.find(o=>o.label?.toLowerCase().includes("partition")) ?? walls.find(o=>o.x>datum+.2 && o.x<p.geometryBounds!.maxX-.2 && Math.abs(o.rotationDeg%180)===90);
  if(centre){
    const a=originX+datum*k,b=originX+centre.x*k;
    line(page,a,149,b,149,.35);line(page,a,146,a,152,.35);line(page,b,146,b,152,.35);
    text(page,"Partition CL from left extent "+((centre.x-datum)*1000).toFixed(1)+" mm",300,104,7);
  }
  const targets=new Set(docs.annotations.filter(a=>a.tag==="REV"&&(!a.viewId||a.viewId===view.id)).map(a=>a.targetId));
  for(const id of targets){
    if(!id||!included.has(id))continue;
    const points=p.paths.filter(path=>path.objectId===id).flatMap(path=>path.points);
    if(!points.length)continue;
    const xs=points.map(q=>originX+q.x*k),ys=points.map(q=>originY+q.y*k);
    const x1=Math.min(...xs)-4,x2=Math.max(...xs)+4,y1=Math.min(...ys)-4,y2=Math.max(...ys)+4;
    command(page,"% Revision cloud "+safe(id));
    let path=num(x1)+" "+num(y1)+" m ";
    for(const [a,b,c,d] of [[x1,y1,x2,y1],[x2,y1,x2,y2],[x2,y2,x1,y2],[x1,y2,x1,y1]]){
      const length=Math.hypot(c-a,d-b),steps=Math.max(1,Math.ceil(length/10));
      const dx=(c-a)/steps,dy=(d-b)/steps;
      for(let j=0;j<steps;j++){
        const x=a+j*dx,y=b+j*dy;
        path+=[x+dy*.5,y-dx*.5,x+dx+dy*.5,y+dy-dx*.5,x+dx,y+dy].map(num).join(" ")+" c ";
      }
    }
    command(page,"q 0.6 w "+path+"h S Q");
  }
  return ["Room schedule | "+heading+" | "+roomUse,"Setting out in model X from the drawn left extent. Verify all datums before use.",...refs];
}

function renderCadView(page: PdfPage, layout: CadViewLayout) {
  const { projection, denominator, pointsPerMetre, originX, originY, dimensionStyle } = layout;
  const x = (value: number) => originX + value * pointsPerMetre;
  const y = (value: number) => originY + value * pointsPerMetre;
  const drawingLabel = layout.section ? `SECTION ${layout.section.axis.toUpperCase()}=${layout.section.offsetM} m | LOOK ${projection.orientation.toUpperCase()}` : `${projection.kind === "plan" ? "TOP" : "ELEVATION"} WIREFRAME PROJECTION | ${projection.orientation.toUpperCase()}`;
  text(page, `${drawingLabel} | ${!projection.bounds ? "NO GEOMETRY / NOT TO SCALE" : denominator === null ? "NOT TO SCALE" : `SCALE 1:${denominator} - PRINT AT 100%`}`, 70, 485, 8, true);
  if (!projection.bounds) text(page, "No visible authored CAD geometry matches this view scope.", 90, 430, 9);
  for (const path of projection.paths) {
    if (!path.points.length) continue;
    command(page, `% CAD object ${safe(path.objectId)}`);
    command(page, `0 G 0 g 0.6 w ${path.points.map((point, index) => `${num(x(point.x))} ${num(y(point.y))} ${index ? "l" : "m"}`).join(" ")}${path.closed ? " h" : ""} S`);
  }
  for (const circle of projection.circles) {
    const cx = x(circle.cx), cy = y(circle.cy), r = circle.radius * pointsPerMetre, k = r * 0.5522847498307936;
    command(page, `% CAD object ${safe(circle.objectId)} circle`);
    command(page, `0 G 0 g 0.6 w ${num(cx + r)} ${num(cy)} m ${num(cx + r)} ${num(cy + k)} ${num(cx + k)} ${num(cy + r)} ${num(cx)} ${num(cy + r)} c ${num(cx - k)} ${num(cy + r)} ${num(cx - r)} ${num(cy + k)} ${num(cx - r)} ${num(cy)} c ${num(cx - r)} ${num(cy - k)} ${num(cx - k)} ${num(cy - r)} ${num(cx)} ${num(cy - r)} c ${num(cx + k)} ${num(cy - r)} ${num(cx + r)} ${num(cy - k)} ${num(cx + r)} ${num(cy)} c h S`);
  }
  for (const dimension of projection.dimensions) {
    const x1 = x(dimension.start.x), y1 = y(dimension.start.y), x2 = x(dimension.end.x), y2 = y(dimension.end.y);
    const dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const reverse = Math.abs(dx) < length * 1e-8 ? dy < 0 : dx < 0;
    const direction = reverse ? -1 : 1;
    const ux = dx / length * direction, uy = dy / length * direction;
    const nx = -uy, ny = ux;
    const label = formatDimensionMetres(dimension.lengthM, dimensionStyle);
    const labelWidth = label.length * 4;
    command(page, `% CAD dimension ${safe(dimension.objectId)}`);
    line(page, x1, y1, x2, y2, 0.3);
    line(page, x1 - nx * 3, y1 - ny * 3, x1 + nx * 3, y1 + ny * 3, 0.3);
    line(page, x2 - nx * 3, y2 - ny * 3, x2 + nx * 3, y2 + ny * 3, 0.3);
    const tx = (x1 + x2) / 2 - ux * labelWidth / 2 + nx * 4;
    const ty = (y1 + y2) / 2 - uy * labelWidth / 2 + ny * 4;
    command(page, `BT /F2 7 Tf ${num(ux)} ${num(uy)} ${num(nx)} ${num(ny)} ${num(tx)} ${num(ty)} Tm (${esc(label)}) Tj ET`);
  }
  const extents = projection.geometryBounds;
  if (projection.kind === "plan" && extents) {
    const width = extents.maxX - extents.minX, depth = extents.maxY - extents.minY;
    const labels: string[] = [];
    if (width > 1e-8) {
      const left = x(extents.minX), right = x(extents.maxX);
      line(page, left, 141, right, 141, 0.45);
      line(page, left, 138, left, 144, 0.45); line(page, right, 138, right, 144, 0.45);
      labels.push(`width ${formatDimensionMetres(width, dimensionStyle)}`);
    }
    if (depth > 1e-8) {
      const bottom = y(extents.minY), top = y(extents.maxY);
      line(page, 54, bottom, 54, top, 0.45);
      line(page, 51, bottom, 57, bottom, 0.45); line(page, 51, top, 57, top, 0.45);
      labels.push(`depth ${formatDimensionMetres(depth, dimensionStyle)}`);
    }
    if (labels.length) text(page, `PROJECTED GEOMETRY EXTENTS | ${labels.join(" | ")}`, CAD_DRAWING.x, 128, 7, true);
  }
  if (projection.bounds && denominator !== null) {
    const targetMetres = 120 / pointsPerMetre;
    const magnitude = 10 ** Math.floor(Math.log10(targetMetres));
    const lengths = [1, 2, 5, 10].map(value => value * magnitude).filter(value => value <= targetMetres);
    const metres = lengths[lengths.length - 1] ?? magnitude;
    const end = CAD_DRAWING.x + metres * pointsPerMetre;
    line(page, CAD_DRAWING.x, 118, end, 118, 0);
    line(page, CAD_DRAWING.x, 114, CAD_DRAWING.x, 122, 0); line(page, end, 114, end, 122, 0);
    text(page, `SCALE BAR ${Number(metres.toPrecision(10))} m | check after printing; disable Fit to page`, CAD_DRAWING.x, 103, 7, true);
  }
  text(page, layout.section ? "Section boundary edges only: geometry beyond the plane, reinforcement and assemblies are not shown." : "Projected edges only: no hidden-line removal, intersections or reinforcement. Not a section cut.", 70, 91, 7);
}
function heading(page: PdfPage, value: string) {
  text(page, value.toUpperCase(), margin + 18, H - 72, 15, true);
  line(page, margin + 18, H - 82, W - margin - 18, H - 82, 0.15);
}
function rows(page: PdfPage, items: { label: string; value: string; basis?: string }[], x: number, y: number, width: number) {
  fill(page, x, y - 14, width, 17, 0.92);
  text(page, "ITEM", x + 5, y - 9, 7, true);
  text(page, "BASIS", x + width - 365, y - 9, 7, true);
  text(page, "QTY / VALUE", x + width - 95, y - 9, 7, true);
  items.forEach((item, index) => {
    const rowY = y - 31 - index * 16;
    line(page, x, rowY - 5, x + width, rowY - 5, 0.82);
    text(page, item.label.slice(0, 48), x + 5, rowY, 7);
    text(page, item.value.slice(0, 20), x + width - 95, rowY, 7);
    if (item.basis) text(page, item.basis.slice(0, 68), x + width - 365, rowY, 6);
  });
}

function scheduleTable(page: PdfPage, result: ScheduleResult, fieldStart: number, rowStart: number) {
  const fields = result.fields.slice(fieldStart, fieldStart + 6);
  const width = 650 / Math.max(fields.length, 1);
  fill(page, 70, 437, 650, 22, 0.92);
  fields.forEach((field, index) => text(page, field.slice(0, Math.floor(width / 4)), 75 + index * width, 445, 7, true));
  result.rows.slice(rowStart, rowStart + 19).forEach((row, index) => {
    const y = 420 - index * 16;
    line(page, 70, y - 5, 720, y - 5, 0.82);
    fields.forEach((_, fieldIndex) => text(page, scheduleCellText(row.cells[fieldStart + fieldIndex]).slice(0, Math.floor(width / 4)), 75 + fieldIndex * width, y, 7));
  });
  text(page, `${result.sourceCount} source records | ${result.rows.length} output rows | rows ${result.rows.length ? rowStart + 1 : 0}-${Math.min(rowStart + 19, result.rows.length)} | columns ${fieldStart + 1}-${Math.min(fieldStart + 6, result.fields.length)}`, 70, 102, 7);
  text(page, "Cells are shortened to fit the page. CSV retains complete field values and all rows.", 70, 91, 7);
}
function communityPages(page: PdfPage, design: CommunityDesign, sheet: string) {
  if (sheet === "plan") {
    const land = landMeters(design.land);
    const scale = Math.min(470 / Math.max(land.w, 1), 330 / Math.max(land.d, 1));
    const ox = 90;
    const oy = 145;
    box(page, ox, oy, land.w * scale, land.d * scale, 0.25);
    text(page, `SITE PLAN  ${land.w.toFixed(1)} x ${land.d.toFixed(1)} m`, ox, oy + land.d * scale + 18, 9, true);
    if (design.parking.mode === "surface") {
      const { requested, bays } = surfaceParkingBayLayout(design);
      for (const bay of bays) box(page, ox + (bay.x + (land.w - bay.width) / 2) * scale,
        oy + (bay.z + (land.d - bay.depth) / 2) * scale, bay.width * scale, bay.depth * scale, 0.4);
      text(page, `SURFACE PARKING ${bays.length} / ${requested} target bays | schematic rectangular grid`, 90, 105, 7);
    }
    design.towers.forEach((tower, index) => {
      const size = towerMeters(tower);
      const x = ox + (tower.x + land.w / 2 - size.w / 2) * scale;
      const y = oy + (tower.z + land.d / 2 - size.d / 2) * scale;
      fill(page, x, y, size.w * scale, size.d * scale, 0.82);
      box(page, x, y, size.w * scale, size.d * scale, 0.3);
      text(page, `T${index + 1}`, x + 4, y + size.d * scale / 2, 7, true);
    });
    design.amenities.forEach((amenity) => {
      const x = ox + (amenity.x + land.w / 2) * scale;
      const y = oy + (amenity.z + land.d / 2) * scale;
      const { w, d, diameter } = amenityFootprint(amenity);
      if (diameter !== undefined) {
        circle(page, x, y, diameter * scale / 2, 0.45);
      } else {
        const width = Math.max(w * scale, 5);
        const depth = Math.max(d * scale, 5);
        box(page, x - width / 2, y - depth / 2, width, depth, 0.45);
      }
      text(page, amenity.label || amenity.kind, x + 3, y + 3, 6);
    });
    text(page, "N", 575, 450, 12, true); line(page, 580, 430, 580, 455, 0.2);
    text(page, `${design.towers.length} tower(s) | ${design.amenities.length} amenity object(s)`, 90, 115, 8);
    text(page, "Graphic plan generated from stored parametric objects. Verify survey, setbacks and orientation.", 90, 95, 7);
  } else if (sheet === "elevation") {
    text(page, "NORTH / PRIMARY ELEVATION - SCHEMATIC", 90, 465, 9, true);
    design.towers.forEach((tower, index) => {
      const x = 90 + index * 155;
      const width = Math.max(48, tower.unitWidth * tower.unitsPerFloor * 0.45);
      const height = Math.max(70, tower.floors * tower.floorHeight * 0.45);
      box(page, x, 105, Math.min(width, 125), Math.min(height, 330), 0.25);
      for (let floor = 1; floor < diagramCount(tower.floors, 300); floor += 1) line(page, x, 105 + floor * Math.min(height, 330) / tower.floors, x + Math.min(width, 125), 105 + floor * Math.min(height, 330) / tower.floors, 0.65);
      text(page, tower.label || `Tower ${index + 1}`, x, 88, 8, true);
      text(page, `${tower.floors} floors | ${tower.facadeMaterial}`, x, 76, 7);
    });
    text(page, "Facade details are schematic; floor lines are capped at 300 per tower.", 90, 95, 7);
  } else {
    text(page, "TYPICAL BUILDING SECTION - SCREENING CUT", 90, 465, 9, true);
    const tower = design.towers[0];
    if (!tower) { text(page, "No tower has been added for this schematic section.", 90, 430, 9); return; }
    const floors = Math.max(1, diagramCount(tower.floors, 300));
    const floorHeight = tower.floorHeight;
    const height = Math.min(310, floors * floorHeight * 45);
    box(page, 180, 105, 190, height, 0.25);
    for (let floor = 1; floor < floors; floor += 1) line(page, 180, 105 + floor * height / floors, 370, 105 + floor * height / floors, 0.65);
    for (let floor = 0; floor <= floors; floor += 1) text(page, `${floorHeight * floor} m`, 385, 101 + floor * height / floors, 7);
    text(page, `${floors} levels | ${floorHeight} m floor-to-floor`, 180, 88, 8, true);
    text(page, "Section is schematic; floor lines are capped at 300. Confirm assemblies, cores and structure.", 90, 75, 7);
  }
}
function infraPages(page: PdfPage, infra: InfraDesign, sheet: string) {
  if (infra.modelReady === false) { text(page, "Infrastructure model has not been generated. Starter geometry is omitted.", 90, 430, 9); return; }
  if (sheet === "plan") {
    text(page, `${INFRA_LABELS[infra.kind]} - CONCEPT PLAN`, 90, 465, 9, true);
    box(page, 90, 145, 560, 260, 0.25);
    if (infra.kind === "highway" && infra.highway) {
      const h = infra.highway;
      const width = h.lanes * h.laneWidthM + 2 * h.shoulderM + h.medianM;
      fill(page, 135, 220, 470, Math.min(75, width * 8), 0.82);
      text(page, `${h.lanes} lanes | ${h.designSpeedKph} km/h | ${h.surface}`, 145, 205, 8);
    } else if (infra.kind === "airport" && infra.airport) {
      for (let i = 0; i < diagramCount(infra.airport.runways, 64); i += 1) { fill(page, 135, 235 + i * 45, 470, 24, 0.82); text(page, `RWY ${i + 1}  ${infra.airport.runwayLengthM} x ${infra.airport.runwayWidthM} m`, 145, 242 + i * 45, 7); }
      if (infra.airport.runways > 64) text(page, "Runway symbols capped at 64.", 90, 100, 7);
    } else if (infra.kind === "ports" && infra.ports) {
      fill(page, 135, 205, 470, 115, 0.88); text(page, `${infra.ports.berths} berths | quay ${infra.ports.berthLengthM * infra.ports.berths} m`, 150, 260, 8);
    } else if (infra.dams) {
      fill(page, 265, 180, 180, 150, 0.82); text(page, `${infra.dams.damType} dam | crest ${infra.dams.crestLengthM} m`, 220, 160, 8);
    }
    text(page, "Location / route geometry and generated model are shown schematically where stored.", 90, 115, 7);
  } else if (sheet === "elevation") {
    text(page, "PRIMARY INFRASTRUCTURE ELEVATION - SCHEMATIC", 90, 465, 9, true);
    const value = infra.dams?.heightM ?? infra.highway?.embankmentHeightM ?? infra.airport?.elevationM ?? infra.ports?.draftM ?? 10;
    const height = Math.min(310, Math.max(70, value * 8));
    fill(page, 180, 105, 300, height, 0.82); box(page, 180, 105, 300, height, 0.25);
    text(page, `${value} m controlling height / depth input`, 180, 88, 8, true);
    text(page, "Profile is a planning abstraction, not a geotechnical, hydraulic, aviation or marine design.", 90, 75, 7);
  } else {
    text(page, "TYPICAL SECTION / CROSS SECTION", 90, 465, 9, true);
    box(page, 125, 155, 500, 210, 0.25);
    line(page, 125, 230, 625, 230, 0.2);
    text(page, "DATUM / EXISTING GROUND (APPROX.)", 135, 240, 7);
    text(page, "Stored drafting, terrain and section settings are carried into the coordination package.", 90, 115, 7);
  }
}

type QuantityRow = Pick<TakeoffItem, "label" | "qty" | "unit" | "basis">;
const quantityText = (value: string) => value.replace(/²/g, "2").replace(/³/g, "3").replace(/×/g, "x").replace(/[−–—]/g, "-");

function reviewQuantities(design: Design) {
  const community = design.community;
  const infra = design.infra;
  const records: QuantityRow[] = [];
  const drafts = cadObjects(design).length;
  if (drafts) records.push({ label: "Authored CAD objects", qty: drafts, unit: "each", basis: "Count of persisted CAD objects" });
  if (community) {
    const land = landMeters(community.land);
    const hasSiteInput = Boolean(community.location || community.land.width !== 1 || community.land.depth !== 1);
    if (hasSiteInput) records.push({ label: "Site rectangle input", qty: Number((land.w * land.d).toFixed(2)), unit: "m2", basis: "Stored plot dimensions. Survey area unconfirmed." });
    if (community.towers.length) records.push({ label: "Towers", qty: community.towers.length, unit: "each", basis: "Count of persisted parametric tower records" });
    if (community.amenities.length) records.push({ label: "Amenities", qty: community.amenities.length, unit: "each", basis: "Count of persisted amenity records" });
    if (community.parking.mode === "surface") {
      const { requested, bays } = surfaceParkingBayLayout(community);
      records.push({ label: "Surface parking target", qty: requested, unit: "bays", basis: "Entered count" });
      records.push({ label: "Modeled surface parking", qty: bays.length, unit: "bays", basis: "2.5 x 5 m outlines within the local plot rectangle" });
    }
    const hasEstimateInputs = hasSiteInput || community.towers.length || community.amenities.length || community.parking.mode !== "none";
    const estimates = hasEstimateInputs ? computeTakeoff(community).items.filter(item => item.qty !== 0 && item.group !== "Schedules" && item.group !== "Excluded from totals" && item.key !== "bays") : [];
    const basement = community.parking.mode === "underground" ? community.parking.underground : undefined;
    const warning = basement && !(Number(basement.parkingWidthM) > 0 && Number(basement.parkingLengthM) > 0)
      ? "Basement estimates use a fallback footprint. Enter the pit width and length and verify the quantities."
      : community.parking.mode === "underground" && !basement ? "Underground parking has no stored basement inputs. Enter the pit dimensions and levels before estimating quantities." : "";
    return { records, estimates, summary: "Counts and stored inputs. Modeled material quantities are unconfirmed.", warning };
  }
  if (infra) {
    for (const facility of infra.facilities ?? []) records.push({ label: facility.kind, qty: facility.count, unit: "each", basis: "Stored facility schedule" });
    const generated = infra.modelReady !== false;
    const estimates = generated ? computeInfraTakeoff(infra).items.filter(item => item.qty !== 0 && item.group !== "Facilities" && item.group !== "Schedules") : [];
    return { records, estimates, summary: "Counts and stored facility inputs.", warning: "" };
  }
  records.push(...design.furniture.map(item => ({ label: item.name, qty: 1, unit: "nos", basis: "Stored catalog item" })));
  const summary = drafts ? "Counts of persisted records. Material quantities are unconfirmed." : `Room ${design.room.widthMm / 1000} x ${design.room.depthMm / 1000} m | stored room envelope`;
  return { records, estimates: [], summary, warning: "" };
}

/** The same bound views and validated layouts drive both preflight and PDF rendering. */
function prepareSheets(design: Design) {
  const docs = documentationFor(design);
  const authoredCad = cadObjects(design).length;
  const sheets: DocumentationSheet[] = docs.sheets.length ? docs.sheets : [{ id: "empty-sheet-index", number: "G-001", name: "Documentation index", viewIds: [] }];
  // Older or imported documents can use custom IDs with the original special sheet numbers.
  const legacySheetIds = new Map([["G-001", "sheet-cover"], ["Q-501", "sheet-boq"], ["S-401", "sheet-schedule"]]);
  const specialSheetIds = new Set(legacySheetIds.values());
  const sheetIds = new Set(sheets.map(sheet => sheet.id));
  const viewsById = new Map<string, DocumentationView>();
  for (const view of docs.views) if (!viewsById.has(view.id)) viewsById.set(view.id, view);
  const layouts = new Map<string, CadViewLayout>();
  const failures = new Map<string, string>();
  const warnings = new Set<string>();
  const sections = sheets.map(sheet => {
    const legacyId = legacySheetIds.get(sheet.number);
    const kind = legacyId && !specialSheetIds.has(sheet.id) && !sheetIds.has(legacyId) ? legacyId : sheet.id;
    const views = sheet.viewIds.map(id => viewsById.get(id)).filter((view): view is DocumentationView => Boolean(view));
    if (kind !== "sheet-cover" && kind !== "sheet-boq") for (const view of views) {
      if (!view.visible || view.kind === "schedule") continue;
      if (view.kind === "section" && !view.section) {
        warnings.add(`${sheet.number} / ${view.name} has no vertical section cut plane. Define the axis, offset and look direction.`);
        continue;
      }
      if (!authoredCad && view.kind === "section") warnings.add(`${sheet.number} / ${view.name} has a cut plane and no authored CAD objects to cut.`);
      if (!authoredCad || !["plan", "elevation", "section"].includes(view.kind)) continue;
      if (!layouts.has(view.id) && !failures.has(view.id)) {
        try { layouts.set(view.id, cadViewLayout(design, view)); }
        catch (error) {
          const message = error instanceof Error ? error.message : "The CAD projection could not be prepared.";
          failures.set(view.id, `Cannot prepare ${view.name} on sheet ${sheet.number}. ${message}`);
        }
      }
      const projection = layouts.get(view.id)?.projection;
      if (!projection) continue;
      if (projection.excludedObjectIds.length) warnings.add(`${sheet.number} / ${view.name} omits ${projection.excludedObjectIds.length} unsupported CAD object(s). See the projection notes for details.`);
      if (projection.hiddenObjectIds.length || projection.outOfScopeObjectIds.length) warnings.add(`${sheet.number} / ${view.name} has ${projection.hiddenObjectIds.length} hidden object(s) and ${projection.outOfScopeObjectIds.length} outside the selected level.`);
      if (!projection.bounds) warnings.add(`${sheet.number} / ${view.name} has no visible authored geometry ${view.kind === "section" ? "intersecting the selected cut and level" : "within the drawing scope"}.`);
      else if (!projection.geometryBounds && projection.dimensions.length) warnings.add(`${sheet.number} / ${view.name} contains authored dimensions without model geometry.`);
    }
    return { sheet, kind, views };
  });

  const community = design.community;
  const infra = design.infra;
  const drawingOmissions: string[] = [];
  const savedFurniture = design.furniture.length || community?.interiors.some(room => room.furniture?.length);
  if (savedFurniture || design.curtains?.enabled) drawingOmissions.push("furniture/curtains");
  if (community?.interiors.length) drawingOmissions.push("room plans");
  if (community?.towers.length || community?.amenities.length || community?.exteriors.length) drawingOmissions.push("generated site/building forms");
  if (community && (community.location || community.land.width !== 1 || community.land.depth !== 1)) drawingOmissions.push("site boundary");
  if (community && community.parking.mode !== "none") drawingOmissions.push("parking layouts");
  if (infra && (infra.modelReady !== false || infra.facilities?.length)) drawingOmissions.push("generated infrastructure and site facilities");
  if (community?.terrain?.samples?.length || infra?.terrain?.samples?.length) drawingOmissions.push("survey terrain");
  if (design.mep?.elements.length || community?.mep?.elements.length || infra?.mep?.elements.length || community?.interiors.some(room => room.mep?.elements.length) || design.cadNetworks?.equipment.length) drawingOmissions.push("MEP/network geometry");
  if (layouts.size && drawingOmissions.length) warnings.add(`CAD drawing scope omits saved ${drawingOmissions.join(", ")}. Review those classes separately.`);
  if (infra?.modelReady === false) warnings.add("Infrastructure model has not been generated. Starter geometry and quantities are omitted.");

  const takeoff = sections.some(section => section.kind === "sheet-boq") ? reviewQuantities(design) : undefined;
  if (takeoff?.estimates.length) warnings.add("The quantity sheet separates stored model records from planning estimates. Review the estimate inputs and allowance factors before relying on them.");
  if (takeoff?.warning) warnings.add(takeoff.warning);
  return { docs, sections, layouts, takeoff, warnings: [...warnings], errors: [...failures.values()] };
}

function buildPages(projectName: string, design: Design, preparation: ReturnType<typeof prepareSheets>): PdfPage[] {
  const { docs, sections, layouts, takeoff, warnings: preflightWarnings } = preparation;
  const compliance = validateDesign(design);
  const pages: PdfPage[] = [];
  const budget = { bytes: 0 };
  const inventory = documentationInventory(design);
  const authoredCad = cadObjects(design).length;
  const continuation = new Map<string, number>();
  const page = (sheet: DocumentationSheet, label = sheet.name, view?: DocumentationView, layout?: CadViewLayout) => {
    if (pages.length >= MAX_PAGES) throw new Error("The PDF exceeds 500 pages. Select fewer views, schedules or rows.");
    const count = (continuation.get(sheet.id) ?? 0) + 1; continuation.set(sheet.id, count);
    const p: PdfPage = [];
    pageBudgets.set(p, budget);
    const classification = layout?.projection.bounds ? `${layout.section ? "CAD SECTION" : "MODEL PROJECTION"} / ${layout.denominator === null ? "NOT TO SCALE" : `SCALE 1:${layout.denominator} (PRINT AT 100%)`} / NOT FOR CONSTRUCTION` : undefined;
    titleBlock(p, projectName, sheet, docs, count, view, classification); heading(p, label);
    if (layout) text(p, `CAD coverage: ${layout.projection.includedObjectIds.length} drawn | ${layout.projection.hiddenObjectIds.length} hidden | ${layout.projection.excludedObjectIds.length} excluded | ${layout.projection.outOfScopeObjectIds.length} outside level | ${layout.projection.notIntersectedObjectIds.length} not cut. See notes.`, 46, H - 96, 7, true);
    else if (authoredCad) text(p, "Authored CAD appears on supported drawing sheets. Other illustrations remain schematic; schedules list supported records.", 46, H - 96, 7, true);
    const revisions = sheet.revisionIds === undefined ? docs.revisions : docs.revisions.filter(revision => sheet.revisionIds!.includes(revision.id));
    const latest = revisions[revisions.length - 1];
    if (latest) text(p, `Revision ${latest.number} | ${latest.date} | ${latest.description}`.slice(0, 120), 70, 82, 7);
    pages.push(p); return p;
  };
  const community = design.community;
  const infra = design.infra;
  const renderPlan = (p: PdfPage) => {
    if (community) communityPages(p, community, "plan"); else if (infra) infraPages(p, infra, "plan"); else {
      const roomW = design.room.widthMm / 1000; const roomD = design.room.depthMm / 1000;
      const scale = Math.min(500 / Math.max(roomW, 1), 300 / Math.max(roomD, 1));
      box(p, 120, 155, roomW * scale, roomD * scale, 0.25); text(p, `ROOM PLAN ${roomW.toFixed(2)} x ${roomD.toFixed(2)} m`, 120, 135, 9, true);
      design.furniture.forEach((item, i) => { const x = 120 + (item.x / 1000 + roomW / 2) * scale; const y = 155 + (item.z / 1000 + roomD / 2) * scale; box(p, x, y, 22, 16, 0.45); text(p, `${i + 1}`, x + 7, y + 5, 7); });
      text(p, "Furniture markers from stored coordinates; catalog sizes are not drawn to scale.", 120, 115, 8);
    }
  };
  const renderElevation = (p: PdfPage) => { if (community) communityPages(p, community, "elevation"); else if (infra) infraPages(p, infra, "elevation"); else { text(p, "INTERIOR WALL ELEVATION - SCHEMATIC", 90, 465, 9, true); box(p, 130, 120, 500, 250, 0.25); text(p, `${design.room.wallHeightMm / 1000} m wall height`, 130, 100, 8); } };
  const renderSection = (p: PdfPage) => { if (community) communityPages(p, community, "section"); else if (infra) infraPages(p, infra, "section"); else { text(p, "INTERIOR ROOM SECTION - SCHEMATIC", 90, 465, 9, true); box(p, 130, 120, 500, Math.min(300, design.room.wallHeightMm / 12), 0.25); text(p, "Room envelope is derived from saved dimensions; assemblies are not specified.", 130, 100, 8); } };
  const review = [...(community?.review?.markers ?? []), ...(infra?.review?.markers ?? [])];
  const listPages = (sheet: DocumentationSheet, label: string, entries: string[], view?: DocumentationView) => {
    const lines: string[] = [];
    const maximumLines = (MAX_PAGES - pages.length) * 20;
    for (const entry of entries) {
      const value = safe(entry);
      const gap = lines.length ? 1 : 0;
      const count = Math.max(1, Math.ceil(value.length / 115)) + gap;
      if (lines.length + count > maximumLines) throw new Error("The PDF notes exceed 500 pages. Select fewer or shorter records.");
      if (gap) lines.push("");
      for (let start = 0; start < Math.max(value.length, 1); start += 115) lines.push(value.slice(start, start + 115));
    }
    if (!lines.length) lines.push("No saved records.");
    for (let start = 0; start < lines.length; start += 20) {
      const p = page(sheet, label, view);
      lines.slice(start, start + 20).forEach((value, index) => text(p, value, 70, 445 - index * 16, 8));
    }
  };
  const notes = (sheet: DocumentationSheet, view?: DocumentationView) => {
    const entries = docs.annotations.filter(annotation => !annotation.viewId || annotation.viewId === view?.id).map(annotation => {
      const matches = annotation.targetId ? inventory.filter(record => record.id === annotation.targetId) : [];
      const target = annotation.targetId ? ` [${matches.length === 1 ? `${matches[0].values.name} (${annotation.targetId})` : matches.length > 1 ? `ambiguous target ${annotation.targetId}` : `missing target ${annotation.targetId}`}]` : "";
      return `${annotation.tag ? `[${annotation.tag}] ` : ""}${annotation.text}${target}`;
    });
    if (entries.length) listPages(sheet, `${view?.name ?? sheet.name} - annotations`, entries, view);
  };
  const liveSchedules = (sheet: DocumentationSheet) => {
    const selected = sheet.scheduleIds === undefined ? docs.schedules : docs.schedules.filter(schedule => sheet.scheduleIds!.includes(schedule.id));
    for (const schedule of selected) {
      const result = buildDocumentationSchedule(design, schedule, inventory);
      if (!result.fields.length) { listPages(sheet, schedule.name, ["No schedule fields selected."]); continue; }
      for (let fieldStart = 0; fieldStart < result.fields.length; fieldStart += 6) for (let rowStart = 0; rowStart < Math.max(result.rows.length, 1); rowStart += 19) {
        const p = page(sheet, `${schedule.name} - live model schedule`); scheduleTable(p, result, fieldStart, rowStart);
      }
      if (result.warnings.length) listPages(sheet, `${schedule.name} - schedule notes`, result.warnings);
    }
  };
  const firstSheet = sections[0].sheet;
  const quantityRows = (sheet: DocumentationSheet, title: string, items: QuantityRow[], summary: string, warning?: string) => {
    for (let start = 0; start < Math.max(items.length, 1); start += 18) {
      const p = page(sheet, title);
      text(p, summary, 70, 465, 8, true);
      if (warning) text(p, warning, 70, 450, 8);
      if (items.length) rows(p, items.slice(start, start + 18).map(item => ({ label: quantityText(item.label), value: `${item.qty} ${quantityText(item.unit)}`, basis: quantityText(item.basis) })), 70, 435, 650);
      else text(p, "No stored occurrence counts or measured geometry inputs on this sheet.", 70, 430, 8);
    }
  };
  for (const { sheet, kind: sheetKind, views } of sections) {
    if (sheetKind === "sheet-cover") {
      const p = page(sheet);
      text(p, safe(projectName).toUpperCase().slice(0, 40), 90, 385, 25, true); text(p, "SCHEMATIC REVIEW SET - NOT FOR CONSTRUCTION", 90, 355, 13);
      text(p, `RECORDED ${docs.status.toUpperCase()} STATUS | ${docs.views.filter(view => view.visible).length} visible views | ${docs.schedules.length} schedules`, 90, 320, 9);
      text(p, "CAD drawing pages state their physical scale or NTS. Print at 100% and check the scale bar.", 90, 290, 8);
      text(p, "Legacy illustrations, notes and schedules are not to scale. Sections require an explicitly defined cut plane.", 90, 256, 8);
      text(p, "Live schedules include stored occurrences; envelope areas and volumes are approximate.", 90, 272, 8);
      text(p, `SCREENING PROFILE: ${compliance.profile.name}`, 90, 240, 8, true);
      if (preflightWarnings.length) text(p, `REVIEW PDF PREFLIGHT | ${preflightWarnings.length} finding(s). See the preflight pages.`, 90, 224, 8, true);
      listPages(sheet, "Sheet index", docs.sheets.map(item => `${item.number} ${item.name} | ${item.viewIds.length} bound view(s)`));
      if (docs.revisions.length) listPages(sheet, "Project revision history", docs.revisions.map(revision => `${revision.number} | ${revision.date} | ${revision.author} | ${revision.description}`));
      notes(sheet);
    } else if (sheetKind === "sheet-boq" && takeoff) {
      quantityRows(sheet, "Stored quantities and model inputs", takeoff.records, takeoff.summary);
      if (takeoff.estimates.length) quantityRows(sheet, "Planning estimates - unconfirmed", takeoff.estimates, "Formula-based allowances. Confirm the input geometry and factors before using these quantities.", takeoff.warning);
      notes(sheet);
    } else {
      if (!views.length && sheetKind !== "sheet-schedule") { const p = page(sheet); text(p, "No model view is bound to this sheet.", 90, 430, 9); notes(sheet); }
      for (const view of views) {
        if (view.kind === "schedule") {
          const p = page(sheet, view.name, view);
          if (view.visible) { text(p, "Selected live schedules follow on continuation pages.", 90, 430, 9); notes(sheet, view); }
          else text(p, `VIEW HIDDEN: ${view.name}`, 90, 430, 9);
          continue;
        }
        const layout = view.visible ? layouts.get(view.id) : undefined;
        const p = page(sheet, view.name, view, layout);
        if (layout) {
          renderCadView(p, layout);
          const projectionNotes = [
            ...reviewOverlay(p,layout,design,docs,view),
            "Scope: authored CAD objects only. Room furniture, generated buildings/site/terrain and MEP/network geometry are not included in this drawing.",
            layout.section ? `Declared vertical cut: ${layout.section.axis.toUpperCase()}=${layout.section.offsetM} m; look direction ${view.orientation}. Only intersected supported solids are drawn, with no beyond-plane geometry.` : "Top projections are not floor cuts. Elevations project all supported edges; overlapping objects remain visible. Circles use standard PDF cubic curves.",
            ...(layout.projection.kind === "plan" && layout.projection.geometryBounds ? ["Plan extent dimensions measure visible projected geometry within the selected level scope. Authored dimensions are excluded from the extent calculation."] : []),
            ...layout.projection.warnings,
            ...(layout.projection.hiddenObjectIds.length ? [`Hidden objects: ${layout.projection.hiddenObjectIds.join(", ")}`] : []),
            ...(layout.projection.excludedObjectIds.length ? [`Excluded objects: ${layout.projection.excludedObjectIds.join(", ")}`] : []),
            ...(layout.projection.outOfScopeObjectIds.length ? [`Outside selected level: ${layout.projection.outOfScopeObjectIds.join(", ")}`] : []),
            ...(layout.projection.notIntersectedObjectIds.length ? [`Solids not intersected by the cut: ${layout.projection.notIntersectedObjectIds.join(", ")}`] : []),
          ];
          listPages(sheet, `${view.name} - projection notes`, projectionNotes, view);
        } else {
          text(p, `RECORDED METADATA ONLY: scale ${view.scale} / orientation ${view.orientation}`.slice(0, 120), 70, 485, 7);
          if (!view.visible) text(p, `VIEW HIDDEN: ${view.name}`, 90, 430, 9);
          else if (authoredCad && view.kind === "section") {
            text(p, "CAD SECTION NOT GENERATED: no section cut plane is defined in this document.", 70, 435, 9, true);
            text(p, "Use authored CAD top/elevation projections for review. This page does not depict a model cut.", 70, 415, 8);
          }
          else if (view.kind === "plan") renderPlan(p); else if (view.kind === "elevation") renderElevation(p); else if (view.kind === "section") renderSection(p);
          else text(p, "Detail view has no generated detail geometry; annotations follow on continuation pages.", 90, 430, 8);
        }
        if (view.visible) notes(sheet, view);
      }
      if (sheetKind === "sheet-schedule") {
        if (!views.length) notes(sheet);
        if (review.length) listPages(sheet, "Saved coordination review", review.map(marker => `${marker.severity.toUpperCase()}: ${marker.text} (${marker.status})`));
        listPages(sheet, "Standards screening", compliance.issues.map(issue => `${issue.severity.toUpperCase()} / ${issue.category}: ${issue.message} | ${issue.basis}`));
        if (design.visualization?.phases.length) listPages(sheet, "Construction phases", design.visualization.phases.map(phase => `${phase.name} | ${phase.durationDays ?? "-"} days | ${phase.crewSize ?? "-"} crew | ${phase.costEstimate ?? "-"} cost | ${phase.dependsOn?.length ?? 0} dependencies`));
      }
    }
    if (sheet.scheduleIds !== undefined || sheetKind === "sheet-schedule" || sheet.viewIds.some(id => docs.views.find(view => view.id === id)?.kind === "schedule" && docs.views.find(view => view.id === id)?.visible)) liveSchedules(sheet);
  }
  if (preflightWarnings.length) listPages(firstSheet, "Review PDF preflight", preflightWarnings);
  const issues = documentationIssues(design); if (issues.length) listPages(firstSheet, "Documentation binding warnings", issues);
  const provenance = engineeringExchangeProvenance(design.engineeringBasis), basis = provenance.designBasis;
  listPages(firstSheet, "Engineering design declaration", [
    provenance.scope,
    "National-code compliance: not assessed. Calculation and exchange verification: unverified. This declaration does not approve the drawing or engineering design.",
    ...(basis ? [`Country: ${basis.countryCode || "undeclared"} | Region: ${basis.region} | Authority: ${basis.authority}`,
      `Reviewer: ${basis.reviewer} | Declaration confirmed: ${basis.confirmed} | ${basis.reviewNote}`,
      ...basis.standards.map(standard => `${standard.code}:${standard.edition} | Adoption: ${standard.adoptionReference} | Amendments: ${standard.amendments} | ${standard.sourceUrl}`),
      ...Object.entries(basis.declaration).map(([name, value]) => `${name}: ${value}`),
      ...basis.criteria.map(criterion => `${criterion.id}: ${criterion.name} = ${criterion.value} ${criterion.unit} | ${criterion.source} | ${criterion.standardId ?? "supplied criterion"} ${criterion.clause ?? ""}`)] : []),
    ...provenance.declarationIssues,
    "The PDF font substitutes non-ASCII characters. Export the engineering declaration JSON for exact original text and complete metadata.",
  ]);
  return pages;
}

/** Prepare the current sheet set once for preview and download. */
export function prepareReviewSheetPdf(design: Design) {
  const preparation = prepareSheets(design);
  return {
    warnings: preparation.warnings,
    errors: preparation.errors,
    build(projectName: string) {
      if (preparation.errors.length) throw new Error(preparation.errors.join("\n"));
      return serializePages(buildPages(projectName || "Untitled project", design, preparation));
    },
  };
}

/** Build a self-contained vector PDF in the browser with no server renderer. */
export function buildSheetPdf(projectName: string, design: Design): Uint8Array<ArrayBuffer> {
  return prepareReviewSheetPdf(design).build(projectName);
}

function serializePages(pages: PdfPage[]): Uint8Array<ArrayBuffer> {
  const objects: string[] = [];
  const add = (value: string) => { objects.push(value); return objects.length; };
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const pageIds: number[] = [];
  const pageEntries: string[] = [];
  pages.forEach((commands) => {
    const stream = commands.join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageId = add(`<< /Type /Page /Parent PAGES /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`);
    pageIds.push(pageId);
    pageEntries.push(`${pageId} 0 R`);
  });
  const pagesId = add(`<< /Type /Pages /Kids [${pageEntries.join(" ")}] /Count ${pageIds.length} >>`);
  pageIds.forEach((id) => { objects[id - 1] = objects[id - 1].replace("/Parent PAGES", `/Parent ${pagesId} 0 R`); });
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  // All commands and text are ASCII; character counts therefore equal UTF-8 byte offsets.
  const header = "%PDF-1.4\n%Groundwork ASCII PDF\n";
  let pdf = header;
  const offsets: number[] = [0];
  objects.forEach((object, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => { pdf += `${String(offset).padStart(10, "0")} 00000 n \n`; });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}


// Separate from measured CAD sheets. Project the same wall faces, openings,
// numbered footprint geometry and warnings as the unscaled client preview.
export function buildConceptPdf(design:Design,levelId:string): Uint8Array<ArrayBuffer> {
  const levels=cadLevels(design),level=levels.find(item=>item.id===levelId);
  if(!level) throw Error("Choose an existing level.");
  const items=level.elevation===0 ? design.furniture.map(furnitureBox) : [];
  const visible=walls(design,level.id).filter(w=>w.object.visible!==false);
  const stair=studyStair(design,level.id);
  const warnings=planWarnings(design,level);
  const pages:PdfPage[]=[];
  const budget={bytes:0};
  function page() {
    if(pages.length>=MAX_PAGES) throw Error("Too many pages. Reduce the number of items before exporting.");
    const p:PdfPage=[];
    pages.push(p);
    pageBudgets.set(p,budget);
    text(p,"GROUNDWORK    /    "+(items.length?"FURNISHED PLAN":"CONCEPT PLAN"),32,568,15,true);
    text(p,level!.name.slice(0,36)+"   |   Floor elevation "+num(level!.elevation)+" m   |   "+items.length+" items",32,549,10);
    text(p,warnings.length?"REVIEW ONLY - resolve before sharing":"For discussion only",495,568,11,true);
    text(p,"Unscaled. Not for construction. Dimensions in mm.",495,549,9);
    line(p,32,534,760,534);
    text(p,"Client concept   /   Visible wall faces and openings. Furniture is shown on the ground floor only.",32,25,9);
    text(p,"Page "+pages.length,705,25,9);
    return p;
  }
  let p=page();
  let dx=design.room.widthMm/2,dz=design.room.depthMm/2;
  for(const f of [...visible,...stair,...items]){
    const a=f.rotationDeg*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
    dx=Math.max(dx,Math.abs(f.x)+(f.w*c+f.d*s)/2);
    dz=Math.max(dz,Math.abs(f.z)+(f.w*s+f.d*c)/2);
  }
  const scale=Math.min(221/dx,202/dz);
  const x=(n:number)=>264+n*scale,y=(n:number)=>310-n*scale;
  const paint=(b:Footprint,tone:number,openings:DraftOpenings=[])=>{
    const a=b.rotationDeg*Math.PI/180,c=Math.cos(a).toFixed(7),s=Math.sin(a).toFixed(7);
    command(p,"q "+c+" "+s+" "+(-Math.sin(a)).toFixed(7)+" "+c+" "+num(x(b.x))+" "+num(y(b.z))+" cm");
    const w=b.w*scale,h=b.d*scale;
    fill(p,-w/2,-h/2,w,h,tone);
    box(p,-w/2,-h/2,w,h,.2);
    for(const opening of openings){
      const left=(opening.offsetM-opening.widthM/2)*1000*scale,width=opening.widthM*1000*scale;
      fill(p,left,-h/2,width,h,1);
      if(opening.kind==="window") line(p,left,0,left+width,0);
    }
    command(p,"Q");
  };
  fill(p,x(-design.room.widthMm/2),y(design.room.depthMm/2),design.room.widthMm*scale,design.room.depthMm*scale,.96);
  for(const b of stair)paint(b,b.landing ? .76 : .95);
  for(const b of visible)paint(b,.25,b.object.openings);
  for(const [i,f] of items.entries()){
    paint(f,.81);
    text(p,String(i+1),x(f.x)-3,y(f.z)-3,9,true);
  }
  text(p,"Solid = wall     Gap = door or void     Thin line = window     Number = furniture",32,66,9);
  if(stair.length) text(p,"Stair and landing are illustrative slab parts only. Verify the vertical route in section.",32,49,9);
  let row=509;
  const write=(s:string,bold=false)=>{
    // Wrap before writing. Do not truncate review reasons or schedule rows.
    for(const piece of s.replace(/\s+/g," ").match(/.{1,35}(?:\s|$)|.{1,35}/g)??[]){
      if(row<53){p=page();row=509;}
      text(p,piece.trim(),505,row,9,bold);
      row-=13;
    }
  };
  if(warnings.length){
    write("REVIEW ONLY",true);
    for(const msg of warnings) write(msg);
    row-=10;
  }
  if(design.cad?.roomIntent?.trialStudyId==="shop"){
    for(const z of clearZones(design)) write(z.name+"   "+z.area.toFixed(2)+" m2");
  }
  if(items.length)write("FURNITURE SCHEDULE",true);
  for(const [i,f] of items.entries()){
    write((i+1)+". "+f.name,true);
    write(num(f.w)+" x "+num(f.d)+" mm, "+num(f.rotationDeg)+" deg");
    write("X "+num(f.x)+"   Z "+num(f.z));
    row-=5;
  }
  return serializePages(pages);
}
