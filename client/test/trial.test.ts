import assert from "node:assert/strict";
import test from "node:test";
import {briefs,study,trialReport} from "../src/lib/trial";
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
