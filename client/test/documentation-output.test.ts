import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { defaultDesign, type DocumentationView } from "../src/types";
import { defaultDocumentation } from "../src/lib/documentation";
import { buildSheetPdf, prepareReviewSheetPdf } from "../src/lib/sheets";
import { createCadObject } from "../src/lib/cadModel";
import { defaultCommunity, defaultUnderground } from "../src/lib/community";
import { defaultInfra } from "../src/lib/infra";
import { buildRetainedIssueArchive, buildSavedReviewFiles, buildSavedReviewPackage, encodeDrawingIssue, REVIEW_ISSUE_MAX_BYTES, reviewFileStem } from "../src/lib/reviewPackage";
import { DEFAULT_TECHNICAL_GRAPHICS, formatDimensionMetres } from "../src/lib/technicalGraphics";

test("review package binds the two export files to the saved revision and records file checksums", async () => {
  const savedAt = "2026-11-30T12:00:00.000Z";
  const project = { design: defaultDesign(), name: "Measured apartment", revision: 8, updatedAt: Date.parse(savedAt) / 1000 };
  const files = await buildSavedReviewPackage(project, "measured-apartment");
  assert.deepEqual(files.map(file => file.name), [
    "measured-apartment-review-sheets.pdf", "measured-apartment.dxf", "groundwork-review-manifest.json",
  ]);
  const manifestFile = files[2];
  assert.equal(typeof manifestFile.content, "string");
  const manifest = JSON.parse(String(manifestFile.content));
  assert.equal(manifest.savedRevision, 8);
  assert.equal(manifest.savedAt, savedAt);
  assert.equal(manifest.dxf.units, "mm");
  const pdf = files[0].content;
  assert.ok(pdf instanceof Blob);
  assert.match(await pdf.text(), /2026-11-30/);
  for (const [index, file] of files.slice(0, 2).entries()) {
    const bytes = typeof file.content === "string" ? Buffer.from(file.content) : Buffer.from(await file.content.arrayBuffer());
    assert.deepEqual(manifest.artifacts[index], { name: file.name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
});

test("drawing publication encodes the same vector PDF and DXF files shown in the preflight", async () => {
  const project = { design: defaultDesign(), name: "– Measured apartment", revision: 4, updatedAt: Date.parse("2026-11-30T12:00:00Z") / 1000 };
  const candidate = await buildSavedReviewFiles(project, reviewFileStem(project.name));
  const issue = await encodeDrawingIssue(candidate);
  assert.deepEqual(issue.artifacts.map(artifact => [artifact.kind, artifact.name]), [
    ["pdf", "measured-apartment-review-sheets.pdf"], ["dxf", "measured-apartment.dxf"],
  ]);
  for (const [index, file] of issue.artifacts.entries()) {
    const bytes = Buffer.from(file.base64, "base64");
    assert.equal(bytes.length, candidate.artifacts[index].byteLength);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
  }
  await assert.rejects(encodeDrawingIssue({ ...candidate, artifacts: candidate.artifacts.map(file => ({ ...file, byteLength: REVIEW_ISSUE_MAX_BYTES })) }), /2\.5 MiB/);
});

test("the retained drawing archive checks exact file and manifest digests before including decisions", async () => {
  const sha = (value: string) => createHash("sha256").update(value).digest("hex");
  const files = { pdf: "%PDF-1.7 fixture", dxf: "0\nSECTION\n", manifest: '{"revision":4}' };
  const manifestSha256 = sha(files.manifest);
  const issue = { manifestSha256, artifacts: (["pdf", "dxf"] as const).map(kind => ({ kind, name: `apartment.${kind}`, byteLength: Buffer.byteLength(files[kind]), sha256: sha(files[kind]) })) };
  const decision = { manifestSha256, reviewerId: "member", reviewerName: "Reviewer", revision: 4, decision: "approved" as const, decidedAt: 100 };
  const other = { ...decision, manifestSha256: "another-manifest" };
  const load = async (kind: keyof typeof files) => new Blob([files[kind]]);
  const entries = await buildRetainedIssueArchive(issue, [decision, other], load);
  assert.deepEqual(entries.map(file => file.name), ["apartment.pdf", "apartment.dxf", "groundwork-issue-manifest.json", "groundwork-issue-decisions.json"]);
  assert.deepEqual(JSON.parse(String(entries[3].content)), { manifestSha256, decisions: [decision] });
  await assert.rejects(buildRetainedIssueArchive(issue, [decision], kind => kind === "manifest" ? Promise.resolve(new Blob([files.manifest + "\n"])) : load(kind)), /checksum does not match groundwork-issue-manifest/);
  await assert.rejects(buildRetainedIssueArchive(issue, [decision], kind => kind === "dxf" ? Promise.resolve(new Blob(["0\nSectION\n"])) : load(kind)), /checksum does not match apartment\.dxf/);
});

// Inspect the final PDF's page objects and referenced streams rather than renderer internals.
function pdfPages(bytes: Uint8Array): string[] {
  const source = new TextDecoder().decode(bytes);
  assert.ok(source.startsWith("%PDF-1.4"));
  assert.ok(source.trimEnd().endsWith("%%EOF"));
  const objects = new Map([...source.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map(match => [Number(match[1]), match[2]]));
  const pages = [...objects.values()].filter(body => body.includes("/Type /Page "));
  assert.ok(pages.length > 0);
  return pages.map(page => {
    const contents = page.match(/\/Contents (\d+) 0 R/);
    assert.ok(contents, "each page references a content stream");
    const body = objects.get(Number(contents[1]));
    assert.ok(body?.includes("\nstream\n"), "each page's content exists");
    return body!.split("\nstream\n")[1].split("\nendstream")[0];
  });
}

test("every exported page remains visibly schematic and not for construction even when status is issued", () => {
  const design = defaultDesign();
  design.documentation = { ...defaultDocumentation(), status: "issued" };
  const pages = pdfPages(buildSheetPdf("Issued concept", design));
  assert.ok(pages.length >= 6, "exercise the cover, geometry, takeoff, schedule and declaration pages");
  for (const page of pages) {
    assert.ok(page.includes("(SCHEMATIC / NOT TO SCALE / NOT FOR CONSTRUCTION)"), "a separated sheet must retain its output limits");
    let textGray = 0;
    for (const command of page.split("\n")) {
      const shades = [...command.matchAll(/(-?\d+(?:\.\d+)?) g\b/g)];
      if (shades.length) textGray = Number(shades.at(-1)![1]);
      if (command.includes(" Tj ET")) assert.ok(textGray <= 0.25, "PDF text must remain dark and readable after shaded boxes");
    }
  }
});

test("renumbered stock sheets retain their cover, takeoff, and schedule content", () => {
  const design = defaultDesign();
  design.furniture.push({ id: "desk-1", type: "desk", name: "Authored review desk", x: 0, z: 0, rotationDeg: 0, scale: 1, color: "#687b74" });
  const docs = defaultDocumentation();
  const numbers = new Map([["sheet-cover", "COVER-A"], ["sheet-boq", "Q-501A"], ["sheet-schedule", "SCHED-A"]]);
  docs.sheets = docs.sheets.filter(sheet => numbers.has(sheet.id)).map(sheet => ({ ...sheet, number: numbers.get(sheet.id)! }));
  design.documentation = docs;
  const pages = pdfPages(buildSheetPdf("Renumbered", design));
  assert.ok(pages.some(page => page.includes("COVER-A") && page.includes("SHEET INDEX")));
  assert.ok(pages.some(page => page.includes("Q-501A") && page.includes("Room 6 x 4 m") && page.includes("Authored review desk")));
  assert.ok(pages.some(page => page.includes("SCHED-A") && page.includes("STANDARDS SCREENING")));
  assert.ok(pages.some(page => page.includes("SCHED-A") && page.includes("COORDINATION SCHEDULE - LIVE MODEL SCHEDULE")));
});

test("authored CAD is drawn on supported views while undefined sections remain explicit", () => {
  const design = defaultDesign();
  design.drafts = [createCadObject("wall")];
  const before = structuredClone(design);
  const pages = pdfPages(buildSheetPdf("CAD concept", design));
  assert.ok(pages.some(page => page.includes("TOP WIREFRAME PROJECTION | NORTH | SCALE 1:100")));
  assert.ok(pages.some(page => page.includes("ELEVATION WIREFRAME PROJECTION | NORTH | SCALE 1:100")));
  assert.ok(pages.some(page => page.includes("CAD SECTION NOT GENERATED: no section cut plane")));
  assert.ok(pages.every(page => page.includes("NOT FOR CONSTRUCTION")));
  assert.ok(pages.every(page => !page.includes("INTERIOR ROOM SECTION")), "CAD section pages cannot substitute an unrelated legacy room envelope");
  assert.deepEqual(design, before, "coverage disclosure does not change the authored model");
});

test("recorded scale and orientation remain identifiable metadata without changing the saved design", () => {
  const design = defaultDesign();
  const docs = defaultDocumentation();
  docs.views[0] = { ...docs.views[0], scale: "1:37", orientation: "west" };
  docs.sheets = [docs.sheets[1]];
  design.documentation = docs;
  const before = structuredClone(design);
  const pages = pdfPages(buildSheetPdf("Review (A)", design));
  assert.ok(pages.some(page => page.includes("(RECORDED METADATA ONLY: scale 1:37 / orientation west)")));
  assert.ok(pages.every(page => page.includes("NOT TO SCALE")));
  assert.ok(pages.every(page => !page.includes("WEST (schematic)")), "the title block must not suggest that the requested elevation was rendered");
  assert.deepEqual(design, before, "export preserves all legacy view metadata and model data");
});

test("continuation pages retain output limits when the set has no cover or generated geometry", () => {
  const design = defaultDesign();
  const docs = defaultDocumentation();
  docs.sheets = [{ id: "notes-only", number: "S-401", name: "Review notes", viewIds: [] }];
  docs.annotations = Array.from({ length: 45 }, (_, index) => ({
    id: "note-" + index,
    text: "Independent review note " + index + " " + "Review the stored assumptions and dimensions. ".repeat(4),
  }));
  design.documentation = docs;
  const pages = pdfPages(buildSheetPdf("Notes-only review", design));
  assert.ok(pages.length > 5, "exercise multiple annotation continuations");
  assert.ok(pages.every(page => page.includes("SCHEMATIC / NOT TO SCALE / NOT FOR CONSTRUCTION")));
});

test("hidden and unbound views still produce classified review pages without rewriting their bindings", () => {
  const design = defaultDesign();
  const docs = defaultDocumentation();
  docs.views[0].visible = false;
  docs.sheets = [
    { id: "hidden", number: "A-101", name: "Hidden view", viewIds: [docs.views[0].id] },
    { id: "unbound", number: "A-102", name: "Unbound view", viewIds: [] },
  ];
  design.documentation = docs;
  const before = structuredClone(design);
  const pages = pdfPages(buildSheetPdf("Incomplete review", design));
  assert.ok(pages.some(page => page.includes("VIEW HIDDEN: Overall plan")));
  assert.ok(pages.some(page => page.includes("No model view is bound")));
  assert.ok(pages.every(page => page.includes("NOT FOR CONSTRUCTION")));
  assert.deepEqual(design, before);
});

function cadDrawing(options: Partial<DocumentationView> = {}) {
  const design = defaultDesign(), docs = defaultDocumentation();
  design.drafts = [{ ...createCadObject("wall"), id: "measured-wall", w: 10, d: 2, h: 3 }];
  docs.views = [{ ...docs.views[0], ...options }];
  docs.sheets = [{ id: "drawing", number: "A-101", name: "Measured CAD drawing", viewIds: [docs.views[0].id] }];
  docs.schedules = [];
  design.documentation = docs;
  return design;
}

function drawnPoints(page: string, objectId: string): { x: number; y: number }[] {
  const lines = page.split("\n"), points: { x: number; y: number }[] = [];
  for (let index = 0; index < lines.length - 1; index++) {
    if (lines[index] !== `% CAD object ${objectId}`) continue;
    for (const match of lines[index + 1].matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) [ml]/g)) points.push({ x: Number(match[1]), y: Number(match[2]) });
  }
  assert.ok(points.length >= 2, "the exported PDF contains actual authored geometry");
  return points;
}
const span = (points: { x: number; y: number }[], axis: "x" | "y") => Math.max(...points.map(point => point[axis])) - Math.min(...points.map(point => point[axis]));
const paperMillimetres = (points: number) => points / 72 * 25.4;
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} mm should equal ${expected} mm on paper`);

test("a known ten-metre CAD edge prints at 100 millimetres at 1:100 without page fitting", () => {
  const design = cadDrawing(), before = structuredClone(design);
  const pages = pdfPages(buildSheetPdf("Measured plan", design)), drawing = pages[0];
  const points = drawnPoints(drawing, "measured-wall");
  close(paperMillimetres(span(points, "x")), 100);
  close(paperMillimetres(span(points, "y")), 20);
  assert.ok(drawing.includes("MODEL PROJECTION / SCALE 1:100 \\(PRINT AT 100%\\) / NOT FOR CONSTRUCTION"));
  assert.ok(drawing.includes("SCALE BAR"));
  assert.ok(pages.slice(1).every(page => page.includes("SCHEMATIC / NOT TO SCALE / NOT FOR CONSTRUCTION")), "notes and declarations cannot inherit a geometric scale");
  assert.deepEqual(design, before);
});

test("measured plan extents change with the saved level geometry at the same physical scale", () => {
  const ground = { id: "ground", name: "Ground", elevation: 0, floorHeight: 3 };
  const upper = { ...ground, id: "upper", name: "Upper", elevation: 3 };
  const design = cadDrawing({ levelId: ground.id });
  const wall = { ...createCadObject("wall", ground), id: "ground-run", w: 10, d: 2 };
  design.cad = { version: 1, revision: 1, levels: [ground, upper] };
  design.drafts = [wall, { ...createCadObject("wall", upper), id: "upper-run", w: 25, d: 9 }];
  const [original] = pdfPages(buildSheetPdf("Ground reference", design));
  assert.ok(original.includes("PROJECTED GEOMETRY EXTENTS | width 10.00 m | depth 2.00 m"));
  assert.ok(!original.includes("% CAD object upper-run"));
  close(paperMillimetres(span(drawnPoints(original, wall.id), "x")), 100);

  const next = structuredClone(design);
  next.drafts![0].w = 10.5;
  const [revised] = pdfPages(buildSheetPdf("Ground reference", next));
  assert.ok(revised.includes("PROJECTED GEOMETRY EXTENTS | width 10.50 m | depth 2.00 m"));
  assert.ok(!revised.includes("width 10.00 m"));
  close(paperMillimetres(span(drawnPoints(revised, wall.id), "x")), 105);
  assert.ok(original.includes("width 10.00 m"));
});

test("PDF uses the actual rotated dimension span and the configured annotation units", () => {
  const design = cadDrawing();
  design.technicalGraphics = {
    ...DEFAULT_TECHNICAL_GRAPHICS,
    dimensionStyle: { ...DEFAULT_TECHNICAL_GRAPHICS.dimensionStyle, units: "mm", precision: 0 },
  };
  const dimension = { ...createCadObject("dimension"), id: "angled-run", x: 7, z: 2, w: 4.75, rotationDeg: 30, label: "obsolete length" };
  design.drafts!.push(dimension);
  const pages = pdfPages(buildSheetPdf("Measured annotations", design));
  const [drawing] = pages, lines = drawing.split("\n");
  const lineIndex = lines.indexOf("% CAD dimension angled-run");
  const points = [...lines[lineIndex + 1].matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?) [ml]/g)].map(match => [Number(match[1]), Number(match[2])]);
  assert.equal(points.length, 2);
  close(paperMillimetres(Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1])), 47.5);
  assert.ok(drawing.includes("(4750 mm)"));
  assert.ok(drawing.includes("PROJECTED GEOMETRY EXTENTS | width 10000 mm | depth 2000 mm"));
  assert.ok(!drawing.includes("obsolete length"));
  assert.ok(pages.some(page => page.includes("PDF dimension labels use measured lengths")));
});

test("imperial PDF and DXF dimension formatting carries a rounded twelve inches into feet", () => {
  const style = { ...DEFAULT_TECHNICAL_GRAPHICS.dimensionStyle, units: "ft-in" as const, precision: 2 };
  assert.equal(formatDimensionMetres(35.999 * 0.0254, style), `3'-0.00"`);
  assert.equal(formatDimensionMetres(35.994 * 0.0254, style), `2'-11.99"`);
});

test("cardinal orientation and elevation change the actual projected PDF geometry", () => {
  const east = pdfPages(buildSheetPdf("East plan", cadDrawing({ orientation: "east" })))[0];
  const eastPoints = drawnPoints(east, "measured-wall");
  close(paperMillimetres(span(eastPoints, "x")), 20);
  close(paperMillimetres(span(eastPoints, "y")), 100);
  const elevation = pdfPages(buildSheetPdf("East elevation", cadDrawing({ kind: "elevation", orientation: "east" })))[0];
  const elevationPoints = drawnPoints(elevation, "measured-wall");
  close(paperMillimetres(span(elevationPoints, "x")), 20);
  close(paperMillimetres(span(elevationPoints, "y")), 30);
  assert.ok(elevation.includes("ELEVATION WIREFRAME PROJECTION | EAST"));
});

test("oversized or invalid scales reject the export without silently shrinking, clipping or mutating the model", () => {
  const design = cadDrawing({ scale: "1:10" }), before = structuredClone(design);
  assert.throws(() => buildSheetPdf("Oversized", design), /does not fit.*not shrunk or clipped/);
  assert.deepEqual(design, before);
  assert.throws(() => buildSheetPdf("Invalid scale", cadDrawing({ scale: "1:0" })), /enter a scale/);
  assert.throws(() => buildSheetPdf("Invalid scale", cadDrawing({ scale: "fit 1:100" })), /enter a scale/);
  assert.throws(() => buildSheetPdf("Undefined direction", cadDrawing({ orientation: "custom" })), /orientation|cardinal|custom/i);
});

test("NTS fits authored geometry but does not claim physical scale or include a misleading scale bar", () => {
  const drawing = pdfPages(buildSheetPdf("Unscaled", cadDrawing({ scale: "NTS" })))[0];
  assert.ok(drawing.includes("MODEL PROJECTION / NOT TO SCALE / NOT FOR CONSTRUCTION"));
  assert.ok(!drawing.includes("SCALE BAR"));
  assert.ok(!drawing.includes("PRINT AT 100%"));
  const points = drawnPoints(drawing, "measured-wall");
  assert.ok(span(points, "x") <= 660 && span(points, "y") <= 300);
});

test("an explicitly defined vertical section prints the actual cut at physical scale and keeps its declared plane", () => {
  const design = cadDrawing({ kind: "section", orientation: "north", section: { axis: "z", offsetM: 0 } });
  const before = structuredClone(design), drawing = pdfPages(buildSheetPdf("Measured cut", design))[0];
  const points = drawnPoints(drawing, "measured-wall");
  close(paperMillimetres(span(points, "x")), 100);
  close(paperMillimetres(span(points, "y")), 30);
  assert.ok(drawing.includes("CAD SECTION / SCALE 1:100 \\(PRINT AT 100%\\) / NOT FOR CONSTRUCTION"));
  assert.ok(drawing.includes("SECTION Z=0 m | LOOK NORTH"));
  assert.ok(drawing.includes("Section boundary edges only"));
  assert.deepEqual(design, before);
  const away = pdfPages(buildSheetPdf("Missed cut", cadDrawing({ kind: "section", orientation: "north", section: { axis: "z", offsetM: 2 } })))[0];
  assert.ok(away.includes("NO GEOMETRY / NOT TO SCALE"));
  assert.ok(away.includes("1 not cut"));
  assert.ok(!away.includes("% CAD object measured-wall"));
});

test("section directions must match the authored plane and never inherit an unrelated elevation", () => {
  assert.throws(() => buildSheetPdf("Mismatched section", cadDrawing({ kind: "section", orientation: "east", section: { axis: "z", offsetM: 0 } })), /orientation|direction|normal|plane/i);
  assert.throws(() => buildSheetPdf("Invalid section", cadDrawing({ kind: "section", orientation: "north", section: { axis: "z", offsetM: Infinity } })), /finite|coordinate|offset/i);
  const withoutPlane = pdfPages(buildSheetPdf("Undefined section", cadDrawing({ kind: "section", orientation: "north" })))[0];
  assert.ok(withoutPlane.includes("CAD SECTION NOT GENERATED"));
  assert.ok(!withoutPlane.includes("% CAD object measured-wall"));
});

test("preflight and PDF disclose missing cuts and actual exclusions on the selected visible sheets", () => {
  const design = defaultDesign();
  const spline = { ...createCadObject("spline"), points: [{ x: 0, z: 0 }, { x: 2, z: 3 }, { x: 4, z: 0 }] };
  design.drafts = [createCadObject("wall"), spline];
  design.furniture = [{ id: "desk", type: "desk", name: "Review desk", x: 0, z: 0, rotationDeg: 0, scale: 1, color: "#687b74" }];
  const docs = defaultDocumentation();
  docs.views.push({ ...docs.views[2], id: "hidden-section", name: "Hidden section", visible: false });
  docs.views.push({ ...docs.views[2], id: "unbound-section", name: "Unbound section" });
  docs.sheets[3].viewIds.push("hidden-section");
  design.documentation = docs;
  const before = structuredClone(design);
  const preflight = prepareReviewSheetPdf(design);
  assert.deepEqual(preflight.errors, []);
  assert.ok(preflight.warnings.some(message => message.includes("A-301 / Typical section has no vertical section cut plane")));
  assert.ok(preflight.warnings.some(message => message.includes("A-101 / Overall plan omits 1 unsupported CAD object")));
  assert.ok(preflight.warnings.some(message => message.includes("omits saved furniture")));
  assert.ok(preflight.warnings.every(message => !/Hidden section|Unbound section|MEP|site\/building/.test(message)));
  const pages = pdfPages(preflight.build("Preflight example"));
  assert.ok(pages.some(page => page.includes("REVIEW PDF PREFLIGHT") && page.includes("no vertical section cut plane")));
  assert.ok(pages.some(page => page.includes("CAD SECTION NOT GENERATED")));
  assert.deepEqual(design, before);
});

test("preflight surfaces a projection error while preserving the oversized drawing guard", () => {
  const design = cadDrawing({ scale: "1:10" });
  const preflight = prepareReviewSheetPdf(design);
  assert.equal(preflight.errors.length, 1);
  assert.match(preflight.errors[0], /A-101.*does not fit/);
  assert.throws(() => preflight.build("Blocked scale"), /not shrunk or clipped/);
  assert.deepEqual(prepareReviewSheetPdf(cadDrawing({ scale: "1:100" })).errors, []);
});

test("community quantity sheets separate persisted records from default and factor-based estimates", () => {
  const design = defaultDesign();
  const community = defaultCommunity("commercial");
  const { parkingWidthM: _width, parkingLengthM: _length, ...underground } = defaultUnderground();
  community.land = { unit: "m", width: 800, depth: 600 };
  community.parking = { mode: "underground", surfaceBays: 0, underground };
  community.drafts = [createCadObject("column")];
  design.community = community;
  const preflight = prepareReviewSheetPdf(design);
  assert.ok(preflight.warnings.some(warning => warning.includes("fallback footprint")));
  const pages = pdfPages(preflight.build("Quantity basis"));
  const records = pages.find(page => page.includes("STORED QUANTITIES AND MODEL INPUTS"));
  assert.ok(records?.includes("Authored CAD objects"));
  assert.ok(records?.includes("480000 m2"));
  assert.doesNotMatch(records!, /Foundation raft|Reinforcement steel|Concrete \d/);
  const estimates = pages.filter(page => page.includes("PLANNING ESTIMATES - UNCONFIRMED"));
  assert.ok(estimates.some(page => page.includes("Foundation raft") && page.includes("BASIS") && page.includes("Pit area x 0.6 m") && page.includes("1932 m3")));
  assert.ok(estimates.some(page => page.includes("Reinforcement steel")));
  assert.ok(estimates.every(page => page.includes("fallback footprint")));
  assert.ok(pages.some(page => page.includes("fallback footprint")));
});

test("an untouched community does not publish default dimensions as a modeled takeoff", () => {
  const design = { ...defaultDesign(), community: defaultCommunity("residential") };
  const pages = pdfPages(buildSheetPdf("Untouched community", design));
  assert.ok(pages.some(page => page.includes("No tower has been added")));
  assert.ok(pages.some(page => page.includes("No stored occurrence counts or measured geometry inputs")));
  assert.ok(!pages.some(page => /PLANNING ESTIMATES - UNCONFIRMED|Site rectangle input|1 levels/.test(page)));
});

test("community review PDF separates the parking target from the outlines that fit the plot", () => {
  const design = defaultDesign();
  const community = defaultCommunity("residential");
  community.land = { width: 8, depth: 12, unit: "m" };
  community.parking = { mode: "surface", surfaceBays: 40 };
  design.community = community;
  const pages = pdfPages(buildSheetPdf("Parking concept", design));
  const plan = pages.find(page => page.includes("SURFACE PARKING 4 / 40 target bays"));
  assert.ok(plan);
  assert.ok(pages.some(page => page.includes("Surface parking target") && page.includes("(40 bays)") &&
    page.includes("Modeled surface parking") && page.includes("(4 bays)")));
});

test("starter infrastructure quantities and geometry are withheld until the model is generated", () => {
  const design = defaultDesign();
  const infra = defaultInfra("highway");
  design.infra = infra;
  const preflight = prepareReviewSheetPdf(design);
  assert.ok(preflight.warnings.some(warning => warning.includes("has not been generated")));
  const pages = pdfPages(preflight.build("New highway"));
  assert.ok(pages.some(page => page.includes("Starter geometry is omitted")));
  assert.ok(!pages.some(page => /PLANNING ESTIMATES - UNCONFIRMED|Embankment fill|HIGHWAY - CONCEPT PLAN/.test(page)));
  const generated = pdfPages(buildSheetPdf("Generated highway", { ...design, infra: { ...infra, modelReady: true } }));
  assert.ok(generated.some(page => page.includes("PLANNING ESTIMATES - UNCONFIRMED") && page.includes("Embankment fill")));
});
