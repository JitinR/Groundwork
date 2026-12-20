import assert from "node:assert/strict";
import test from "node:test";
import {briefs,study,trialReport,recoveredBrief} from "../src/lib/trial";
import {cadLevels,validateDocument} from "../src/lib/cadModel";
import {transferFile,readTransfer} from "../src/lib/drawingTransfer";
import {readRecovery,recoveryFile} from "../src/lib/projectCapacity";
import {buildIfcStep} from "../src/lib/bim";
import {assessRoom, placementIssues} from "../src/lib/roomAssessment";

for(const b of briefs) test("Trial · "+b.title,async()=>{
  const model=study(b);
  validateDocument(model);
  assert.equal(cadLevels(model).length,b.id==="levels"?3:1);
  for(const item of model.furniture)assert.deepEqual(placementIssues(model,item),[]);
  if(b.id!=="levels"){
    const assessment=assessRoom(model);
    assert.equal(assessment.supported,true);
    assert.deepEqual(assessment.issues,[]);
  }
  const raw=JSON.stringify(model);
  assert.equal(await readTransfer(new Blob([await transferFile(model)])),raw);
  assert.equal(JSON.stringify(await readRecovery(new Blob([await recoveryFile(model)]))),raw);
  assert.equal((buildIfcStep(model).match(/=IFCBUILDINGSTOREY\(/g)||[]).length,b.id==="levels"?3:1);
});
test("Trial reports retain failures and exclude drawing and account data",()=>{
  const report=trialReport(briefs[0],["Completed alone","Blocked","Abandoned"],4200,1,7,"Yes","a".repeat(802));
  assert.equal(report.seconds,4);
  assert.equal(report.note.length,800);
  assert.equal(report.tasks[2].result,"Abandoned");
  assert.deepEqual(Object.keys(report).sort(),["brief","errors","format","note","rating","reuse","seconds","tasks"]);
});

test("verified recovery copies keep their own study across all 25 source and destination pairs", async () => {
  for (const source of briefs) {
    const design = study(source);
    if (source.id === 'office') design.furniture[0].x = -1800;
    const file = new Blob([await recoveryFile(design)]);
    const copy = await readRecovery(file);
    assert.equal(recoveredBrief(copy),source);
    for (const selected of briefs) {
      const from = recoveredBrief(study(selected));
      const to = recoveredBrief(copy);
      assert.equal(to.id !== from.id, source.id !== selected.id);
      assert.equal(trialReport(to, ["Blocked","Blocked","Blocked"], 1000, 0, 5, "No", "").brief, source.id);
    }
  }
});

test("unlabelled and unknown files get a neutral guide, never the previous study", async () => {
  const design = study(briefs[2]);
  for (const id of [undefined, "unrecognised"]) {
    design.cad!.roomIntent!.trialStudyId = id;
    const recovered = await readRecovery(new Blob([await recoveryFile(design)]));
    assert.equal(recoveredBrief(recovered).id,"custom");
  }
});

test("Clear room areas use inside faces and update or stop on changed geometry",async()=>{
  const {clearZones}=await import("../src/lib/roomAssessment");
  const flat=study(briefs[0]), three=study(briefs[1]);
  const bedroom=clearZones(flat).find(z=>z.name==="Bedroom 1")!;
  assert.deepEqual([Math.round(bedroom.width),Math.round(bedroom.depth),bedroom.area.toFixed(2)],[3180,5760,"18.32"]);
  assert.deepEqual(clearZones(three).filter(z=>z.name.startsWith("Bedroom")).map(z=>z.area.toFixed(2)),["22.74","22.74","22.74"]);
  flat.drafts![5].x += .1;
  assert.equal(Math.round(clearZones(flat)[1].width),3080);
  flat.drafts![5].w -= .1;
  assert.deepEqual(clearZones(flat),[]);
  assert.deepEqual(clearZones(study(briefs[3])),[]);
});

test("Shop fittings, stair landings and slab openings survive recovery",async()=>{
  const {clearZones,studyStair}=await import("../src/lib/roomAssessment");
  const shop=study(briefs[4]);
  assert.deepEqual(clearZones(shop).map(z=>z.name),["Sales floor","Stockroom"]);
  assert.deepEqual(shop.furniture.map(f=>f.name),["Sales counter","Display rack","Stockroom shelving"]);
  const d=await readRecovery(new Blob([await recoveryFile(study(briefs[3]))]));
  for(const level of cadLevels(d)){
    const parts=studyStair(d,level.id);
    assert.equal(parts.length,17);
    assert.equal(parts.filter(t=>t.landing).length,1);
    if(!level.elevation)continue;
    const floor=d.drafts!.filter(o=>o.kind==="slab" && o.family?.levelId===level.id && !o.label?.includes(" stair "));
    assert.equal(floor.length,4);
    assert.ok(floor.every(o=>Math.abs(o.x-2.2)>=o.w/2 || Math.abs(o.z)>=o.d/2));
  }
});
