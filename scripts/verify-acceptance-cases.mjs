// Property checks use independent arithmetic. The GAN supplies inputs only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultDesign } from "../client/src/types.ts";
import { computeInfraTakeoff, defaultInfra } from "../client/src/lib/infra.ts";
import { planningForRoom, mepPlanningSummary } from "../client/src/lib/mep.ts";
import { planDistance } from "../client/src/lib/planMeasure.ts";
import { nextWallOpening } from "../client/src/lib/wallOpening.ts";

const { seed, steps, samples } = JSON.parse(readFileSync(0, "utf8"));
assert.equal(samples.length, 512);
const lanesTested = new Set();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " differs from " + b);
for (const [index, values] of samples.entries()) {
  assert.equal(values.length, 8);
  assert.ok(values.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
  const [a,b,c,d,e,f,g,h] = values;
  const road = defaultInfra("highway");
  const lanes = 2 + Math.round(10*a), width = 2.5 + Math.round(b * 20)/10;
  const median = Math.round(c * 20)/2, shoulder = Math.round(d*20)/4, length = 41 + Math.round(e*4959);
  Object.assign(road.highway,{lanes,laneWidthM:width,medianM:median,shoulderM:shoulder});
  road.location = {routeLengthM:length};
  const actual = computeInfraTakeoff(road).items.find(row => row.key === "subgrade");
  near(actual.qty, (lanes*width + 2*shoulder + median + 6)*length);
  lanesTested.add(lanes);
  const room = {...defaultDesign().room,widthMm:2000+Math.round(28000*f),depthMm:2000+Math.round(28000*g),wallHeightMm:2200+Math.round(3800*h)};
  const { mep } = planningForRoom(undefined,room);
  near(mepPlanningSummary(mep).airflowM3h, room.widthMm*room.depthMm*room.wallHeightMm/1e9*6);
  const larger = {...room,widthMm:room.widthMm+1};
  assert.equal(planningForRoom({...mep,planningSource:"manual"},larger).mismatch,true);
  near(planDistance({x:-width,z:0},{x:median,z:length}),Math.sqrt((width+median)**2+length**2));
  const window = nextWallOpening("window",room.widthMm/1000,room.wallHeightMm/1000);
  assert.ok(window && window.kind === "window" && window.sillM + window.heightM <= room.wallHeightMm/1000, "Window case " + index);
}
assert.equal(lanesTested.size,11);
console.log(JSON.stringify({seed,steps,generatedCases:samples.length,laneCounts:[...lanesTested].sort((a,b)=>a-b),result:"pass"}));
