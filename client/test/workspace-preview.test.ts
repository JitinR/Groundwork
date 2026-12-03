import { strict as assert } from "node:assert";
import { test } from "node:test";
// The preview is a public ES module and runs without a browser or account.
// @ts-ignore public JavaScript module
import { applyPreviewDimensions, previewDrawing, previewInputValues, previewMetrics, sample } from "../public/workspace-preview.js";
test("unit changes retain the same physical sample and convert area quadratically", () => {
  assert.deepEqual(previewMetrics("m"), { width: 12, depth: 8, height: 3, area: 96 });
  assert.deepEqual(previewMetrics("mm"), { width: 12000, depth: 8000, height: 3000, area: 96000000 });
  const feet = previewMetrics("ft");
  assert.ok(Math.abs(feet.width * .3048 - 12) < 1e-10);
  assert.ok(Math.abs(feet.area * .3048 ** 2 - 96) < 1e-10);
  assert.deepEqual(sample, { widthM: 12, depthM: 8, heightM: 3 });
});

test("room edits use physical dimensions and a unit-only round trip does not move the plan", () => {
  const changed = applyPreviewDimensions(sample, "mm", { width: "10000", depth: "7500" });
  assert.deepEqual(changed.invalid, []);
  assert.deepEqual(changed.room, { widthM: 10, depthM: 7.5, heightM: 3 });
  assert.equal(previewMetrics("m", changed.room).area, 75);
  const feet = previewInputValues(changed.room, "ft");
  assert.deepEqual(applyPreviewDimensions(changed.room, "ft", feet).room, changed.room);
  const amended = applyPreviewDimensions(changed.room, "ft", { ...feet, width: "30" });
  assert.equal(amended.room.widthM, 9.144);
  assert.equal(amended.room.depthM, 7.5);
});

test("invalid drafts preserve the applied room and rounded unit limits can be entered", () => {
  const invalid = applyPreviewDimensions(sample, "m", { width: "", depth: "31" });
  assert.deepEqual(invalid.invalid, ["width", "depth"]);
  assert.equal(invalid.room, sample);
  const partial = applyPreviewDimensions(sample, "m", { width: "14", depth: "-2" });
  assert.deepEqual(partial.invalid, ["depth"]);
  assert.equal(partial.room, sample);
  const { min, max } = previewInputValues(sample, "ft");
  const bounds = applyPreviewDimensions(sample, "ft", { width: min, depth: max });
  assert.deepEqual(bounds.invalid, []);
  assert.ok(Math.abs(bounds.room.widthM - 2) < 0.000001);
  assert.ok(Math.abs(bounds.room.depthM - 30) < 0.000001);
});

test("the plan, section, spoken units and partition areas stay aligned", () => {
  const room = applyPreviewDimensions(sample, "m", { width: "8", depth: "6" }).room;
  const plan = previewDrawing(room, "m", "plan", "half");
  assert.equal(plan.outline.width / plan.outline.height, 8 / 6);
  assert.match(plan.partition, /^M.+V/);
  assert.deepEqual(plan.zoneAreas, [24, 24]);
  assert.match(plan.description, /width 8 metres, depth 6 metres, height 3 metres and footprint 48 square metres/);
  assert.match(plan.description, /Partition at 50%/);
  const section = previewDrawing(room, "ft", "section", "sixty");
  assert.equal(section.outline.width / section.outline.height, 8 / 3);
  assert.equal(section.labelSecond.text, "9.84 ft");
  assert.equal(section.partition, "");
  assert.match(section.description, /width 26.25 feet, depth 19.69 feet, height 9.84 feet/);
  assert.match(section.description, /60% of the width/);
  assert.doesNotMatch(section.description, /metres/);
});
