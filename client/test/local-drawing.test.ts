import assert from "node:assert/strict";
import test from "node:test";
import { cadObjects } from "../src/lib/cadModel";
import { compareDrawing, drawingKey, keepVersion, listVersions, openDrawing, saveDrawing, versionPrefix } from "../src/lib/localDrawing";

function fixture() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    get length() { return entries.size; },
    key: (i: number) => [...entries.keys()][i] ?? null,
  };
}

test("guest save reopens the exact drawing and refuses competing stale tabs", async () => {
  const store = fixture();
  const open = () => openDrawing(() => store);
  const first = open(), second = open();
  assert.equal(store.length, 0);
  assert.equal(cadObjects(first.design).length, 6);
  cadObjects(first.design)[0].label = "Option B";
  const saved = await saveDrawing(store, first.design, first.stored);
  assert.ok(saved);
  assert.deepEqual(open().design, JSON.parse(JSON.stringify(first.design)));
  assert.equal(await saveDrawing(store, second.design, second.stored), null);
  assert.equal(open().stored, saved);
  const stale = open();
  const current = open();
  cadObjects(current.design)[0].label = "Option C";
  assert.ok(await saveDrawing(store, current.design, current.stored));
  assert.equal(await saveDrawing(store, stale.design, stale.stored), null);
  assert.equal(cadObjects(open().design)[0].label, "Option C");
});

test("a waiting save rechecks storage inside the cross-tab lock", async () => {
  const store = fixture();
  const { design } = openDrawing(() => store);
  const lock = { request: async (key: string, run: () => string | null) => {
    assert.equal(key, drawingKey);
    store.setItem(key, "newer");
    return run();
  } } as unknown as Pick<LockManager, "request">;
  assert.equal(await saveDrawing(store, design, null, lock), null);
  assert.equal(store.getItem(drawingKey), "newer");
});

test("independent named versions keep original geometry and isolate unreadable records", () => {
  const store = fixture();
  const { design } = openDrawing(() => store);
  keepVersion(store, design, " A ");
  cadObjects(design)[1].label = "West wall";
  keepVersion(store, design, "B");
  store.setItem("other-application", "not a drawing");
  store.setItem(versionPrefix + "invalid", "{");
  const { versions, skipped } = listVersions(store);
  assert.equal(skipped, 1);
  assert.equal(versions.length, 2);
  assert.equal(store.getItem(drawingKey), null);
  const a = versions.find(x => x.name === "A")!;
  assert.deepEqual(compareDrawing(a.design, design), { added: 0, changed: 1, removed: 0 });
  assert.throws(() => keepVersion(store, design, "  "));
});

test("unreadable drafts and quota failures cannot silently replace a saved drawing", async () => {
  const store = fixture();
  store.setItem(drawingKey, "{");
  const recovered = openDrawing(() => store);
  assert.ok(recovered.problem);
  assert.equal(await saveDrawing(store, recovered.design, recovered.stored), null);
  assert.equal(store.getItem(drawingKey), "{");
  store.setItem = () => { throw new Error("storage full"); };
  await assert.rejects(saveDrawing(store, recovered.design, "{"), /storage full/);
  assert.equal(store.getItem(drawingKey), "{");
});

test("an A/B ZIP reopens with both complete review sets, changed IDs and matching checksums", async () => {
  const { optionPackage } = await import("../src/lib/optionPackage");
  const { zipFiles } = await import("../src/lib/download");
  const { createHash } = await import("node:crypto");
  const { default: JSZip } = await import("jszip");
  const first = openDrawing(fixture).design;
  const next = structuredClone(first);
  const wall = cadObjects(next).find(object => object.kind === "wall")!;
  wall.x += .3;
  const files = await optionPackage({ design: first, name: "Scheme A", createdAt: Date.now() }, next);
  const zip = await JSZip.loadAsync(await (await zipFiles(files)).arrayBuffer());
  const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
  assert.equal(manifest.summary.changed, 1);
  assert.equal(manifest.files.length, 7);
  assert.ok((await zip.file("comparison.txt")!.async("string")).includes(wall.id));
  for (const file of manifest.files) {
    const bytes = await zip.file(file.name)!.async("uint8array");
    assert.equal(bytes.length, file.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
  }
  for (const extension of [".dxf", ".ifc", "-review-sheets.pdf"]) {
    assert.notEqual(manifest.files.find((item: { name: string }) => item.name === "A" + extension).sha256,
      manifest.files.find((item: { name: string }) => item.name === "B" + extension).sha256);
  }
});

test("measured rooms and older guest saves exchange only the authored shell", async () => {
  const { buildIfcStep } = await import("../src/lib/bim");
  const { dxfExportScope } = await import("../src/lib/dxf");
  const { defaultDesign } = await import("../src/types");
  const store = fixture();
  const { design } = openDrawing(() => store);
  assert.equal(design.cad?.authoredRoomShell, true);
  design.room.widthMm = 9100;
  delete design.cad!.authoredRoomShell;
  store.setItem(drawingKey, JSON.stringify(design));
  const migrated = openDrawing(() => store).design;
  const step = buildIfcStep(migrated);
  assert.equal(step.match(/=IFCWALL\(/gi)?.length, 5);
  assert.equal(step.match(/=IFCSLAB\(/gi)?.length, 1);
  assert.doesNotMatch(step, /=IFCROOF\(/i);
  assert.ok(dxfExportScope(migrated).warnings.some(w => w.includes("authored CAD objects replace")));
  assert.equal(buildIfcStep(defaultDesign()).match(/=IFCWALL\(/gi)?.length, 4);
});

test("implicit Ground keeps the measured floor flush with the wall bases in BIM and IFC", async () => {
  const { buildBimExchange, buildIfcStep, inspectGroundworkIfcSources } = await import("../src/lib/bim");
  const { design } = openDrawing(() => fixture());
  assert.equal(design.cad?.levels?.length ?? 0, 0);
  for (const entities of [JSON.parse(buildBimExchange(design)).entities, inspectGroundworkIfcSources(buildIfcStep(design)).entities]) {
    const slab = entities.find((e: { type: string }) => e.type === "DRAFT_SLAB").geometry;
    assert.equal(slab.yM, -0.15);
    const walls = entities.filter((e: { type: string }) => e.type === "DRAFT_WALL");
    assert.equal(walls.length, 5);
    for (const wall of walls) assert.equal(slab.yM + slab.heightM, wall.geometry.yM);
  }
});
