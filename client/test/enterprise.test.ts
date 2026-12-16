import test from "node:test";
import assert from "node:assert/strict";
import {defaultDesign} from "../src/types";
import {capacity,saveProblem,readRecovery,recoveryFile} from "../src/lib/projectCapacity";
import {createCadObject} from "../src/lib/cadModel";

test("T01 request envelope and character boundaries differ, recovery verifies integrity",async()=>{
  const d=defaultDesign();
  assert.equal(saveProblem(d,4000000),"");
  assert.ok(saveProblem(d,4000001));
  assert.ok(capacity(d,{name:"測".repeat(1400000)}).problem);
  const file=await recoveryFile(d);
  assert.deepEqual(await readRecovery(new Blob([file])),JSON.parse(JSON.stringify(d)));
  await assert.rejects(readRecovery(new Blob([file.replace('"sha256":"','"sha256":"0')])));
});
test("T01 2k/5k/10k supported recovery round trips without truncation",async()=>{
  for(const count of [2000,5000,10000]){
    const d=defaultDesign();
    d.drafts=Array.from({length:count},(_,i)=>({...createCadObject("wall"),id:"wall-"+i,x:i%100,z:Math.floor(i/100)}));
    const file=await recoveryFile(d);
    assert.equal(JSON.stringify(await readRecovery(new Blob([file]))),JSON.stringify(d));
    if(count===10000) assert.ok(capacity(d).problem);
  }
});
import {temporaryStore,clearGuestDrawing,privacyRequest} from "../src/lib/guestPrivacy";
import {drawingKey,versionPrefix} from "../src/lib/localDrawing";
test("R02 temporary guest store isolates sessions and guarded removal preserves other records",async()=>{
  const store=temporaryStore();store.setItem(drawingKey,"saved");
  store.setItem(versionPrefix+"1","version");store.setItem("another","unrelated");
  assert.equal(temporaryStore().getItem(drawingKey),null);
  await assert.rejects(clearGuestDrawing(store,"saved",true));
  await assert.rejects(clearGuestDrawing(store,"older",false));
  assert.equal(store.getItem(drawingKey),"saved");
  await clearGuestDrawing(store,"saved",false);
  assert.equal(store.length,2);assert.equal(store.getItem(versionPrefix+"1"),"version");
  assert.notEqual(privacyRequest().reference,privacyRequest().reference);
});
import {makeRoom,assessRoom} from "../src/lib/roomAssessment";
test("D01 measurement basis survives handoff, hidden walls, edits and unsupported geometry",async()=>{
  for(const inside of [false,true]){
    const d=makeRoom({width:6000,depth:4000,height:2700,thickness:120,inside},.5,true);
    assert.equal(d.room.widthMm,inside?6240:6000);
    const copy=await readRecovery(new Blob([await recoveryFile(d)]));
    const r=assessRoom(copy);
    assert.equal(Math.round(r.clearWidth),inside?6000:5760,r.reason);
    assert.equal(Math.round(r.clearDepth),inside?4000:3760);
    assert.deepEqual(r.issues,[]);
    copy.drafts![1].visible=false;
    assert.match(assessRoom(copy).issues.join(),/Hidden/);
    copy.drafts![1].z+=.12;
    assert.equal(assessRoom(copy).supported,false);
  }
});
test("D01 rotated partition opening and blocked route",()=>{
 const d=makeRoom({width:6000,depth:4000,height:2700,thickness:120,inside:false},.5,true);
 d.furniture=[{type:"sofa",id:"s",color:"#aaa",scale:1,name:"Seat",x:0,z:0,rotationDeg:90}];
 const r=assessRoom(d);
 assert.match(r.issues.join(),/swing/);
 assert.match(r.issues.join(),/continuous/);
});
import {computeTakeoff} from "../src/lib/takeoff";
import {defaultCommunity} from "../src/lib/community";
test("C01 one concrete basis with net wall openings and no duplicated steel",()=>{
  const community=defaultCommunity("residential");
  const wall={...createCadObject("wall"),w:5,d:.2,h:3,openings:[{id:"d",kind:"door" as const,widthM:1,heightM:2,sillM:0,offsetM:0}]};
  const allowance=computeTakeoff({...community,quantityBasis:"allowances",drafts:[]});
  const mixed=computeTakeoff({...community,quantityBasis:"allowances",drafts:[wall]});
  assert.equal(mixed.summary.concreteM3,allowance.summary.concreteM3);
  assert.equal(mixed.summary.steelT,allowance.summary.steelT);
  const measured=computeTakeoff({...community,quantityBasis:"authored",drafts:[wall]});
  assert.equal(measured.summary.concreteM3,2.6);
  assert.equal(measured.summary.steelT,.26);
  assert.equal(measured.items.find(i=>i.key==="superstructure")?.group,"Excluded from totals");
});
import {recordAction} from "../src/lib/coordinationReview";
test("D05 keep contacts separate, require evidence and invalidate stale disposition",()=>{
 const d=makeRoom({width:6000,depth:4000,height:2700,thickness:120,inside:false},.5,true);
 const revision=d.cad!.revision;
 const clash={kind:"solid-containment",a:"a",b:"b"};
 d.cad!.analyses=[{id:"cad-mesh-coordination",sourceRevision:revision,sourceObjectIds:[],status:"current",method:"mesh",units:"m",inputs:{},assumptions:[],designBasis:"concept",result:{clashes:[clash,{...clash,kind:"coplanar-contact"}]}}];
 const action={pair:JSON.stringify([clash.kind,"a","b"]),revision,owner:"lead",discipline:"MEP",basis:"schematic",status:"resolution proposed" as const,evidence:"revision log"};
 assert.throws(()=>recordAction(d,{...action,evidence:""}));
 assert.throws(()=>recordAction(d,{...action,basis:""}));
 assert.throws(()=>recordAction(d,{...action,status:"contact reviewed"}));
 const next=recordAction(recordAction(d,action),{...action,status:"contact reviewed",pair:'["coplanar-contact","a","b"]'});
 assert.equal(next.cad?.reviewActions?.length,2);
 next.cad!.revision++;
 assert.throws(()=>recordAction(next,action),/Recalculate/);
});
import {defaultDocumentation} from "../src/lib/documentation";
import {buildSheetPdf} from "../src/lib/sheets";
test("D04 recipient PDF locates partition and carries room basis, revision cloud and use",()=>{
 const d=makeRoom({width:6000,depth:4000,height:2700,thickness:120,inside:false},.5,true);
 d.documentation=defaultDocumentation();
 d.documentation.annotations=[{id:"mark",targetId:d.drafts![5].id,tag:"REV",text:"move wall"},{id:"use",tag:"ROOM",text:"Studio"}];
 const pdf=Buffer.from(buildSheetPdf("Test",d)).toString("latin1");
 assert.match(pdf,/Partition CL from left extent 3000.0 mm/);
 assert.match(pdf,/Revision cloud/);
 assert.match(pdf,/ORIGINAL ROOM OUTSIDE 6000 x 4000 mm . Studio/);
 assert.match(pdf,/SCALE 1:100/);
});
import {buildIfcStep,validateIfcStep} from "../src/lib/bim";
test("D02 authored levels own their objects without a duplicate fallback at datum",()=>{
 const d=defaultDesign(),levels=[0,3,6].map((elevation,i)=>({id:"L"+i,name:"Floor "+i,elevation,floorHeight:3}));
 d.cad={version:1,revision:1,levels,authoredRoomShell:true};
 d.drafts=levels.map(l=>createCadObject("wall",l));
 const step=buildIfcStep(d);
 assert.equal(step.match(/=IFCBUILDINGSTOREY\(/g)?.length,3);
 assert.equal(step.match(/=IFCRELCONTAINEDINSPATIALSTRUCTURE\(/g)?.length,3);
 assert.ok(validateIfcStep(step).valid);
 d.drafts.push(createCadObject("wall"));
 assert.equal(buildIfcStep(d).match(/=IFCBUILDINGSTOREY\(/g)?.length,3);
});
import {documentationInventory} from "../src/lib/documentationSchedule";
test("D03 reconcile catalog envelope, finish and scale with schedule",()=>{
 const d=defaultDesign();
 d.furniture=[{id:"bench",type:"compact-sofa",name:"Sofa",scale:1,x:0,z:0,rotationDeg:90,color:"#123456",finish:"satin"}];
 const record=documentationInventory(d).find(item=>item.id==="bench")!;
 assert.equal(record.values["width m"],1.8);
 assert.equal(record.values["depth m"],.85);
 assert.equal(record.values.material,"satin");
 assert.match(buildIfcStep(d),/IFCMATERIAL\('satin'/);
});
import {calculateConstructionSchedule,recordScheduleChange} from "../src/lib/constructionSchedule";
import type {ConstructionScheduleSettings} from "../src/types";
test("O03 preserve baseline, procurement delay and progress snapshot across replacement and clear",()=>{
 const phases=[{id:"a",name:"Procurement",durationDays:2,start:0,end:50,costEstimate:100,earliestStartDay:0,progressPercent:0},
 {id:"b",name:"Install",durationDays:2,start:50,end:100,dependsOn:["a"],costEstimate:50}];
 let settings:ConstructionScheduleSettings={mode:"dependency",startDate:"2026-12-23"};
 for(const [i,reason] of ["Initial","Procurement delay includes holiday","Reported progress"].entries()){
   phases[0].earliestStartDay=i?3:0;phases[0].costEstimate=100+i*25;phases[0].progressPercent=25*i;
   const report=calculateConstructionSchedule(phases,settings);
   assert.ok(report.valid,report.errors.join());
   settings=recordScheduleChange(settings,report,phases,"Approval "+i,reason,"capture",new Date(2026,11,20+i).toISOString());
 }
 assert.equal(settings.changeLog?.[0].phases[0].progressPercent,0);
 assert.equal(settings.changeLog?.[1].costChange,25);
 assert.equal(settings.baseline?.entries[1].startDay,5);
 const cleared=recordScheduleChange(settings,calculateConstructionSchedule(phases,settings),phases,"Review","Archive","clear",new Date().toISOString());
 assert.equal(cleared.changeLog?.[3].before?.entries[0].costEstimate,150);
 assert.equal(cleared.baseline,undefined);
});

import { MAX_DESIGN_BYTES, validateDesignComplexity } from "../../server/src/designValidation";
import { saveLimit, maxDesignDepth, maxDesignNodes } from "../src/lib/designLimits";
test("T02 client preflight and service agree at both sides of complexity limits", () => {
  assert.equal(saveLimit, MAX_DESIGN_BYTES);
  const nested = (depth: number) => Array.from({length: depth}).reduce<unknown>(v => [v], 0);
  for (const [value, valid] of [
    [nested(maxDesignDepth), true], [nested(maxDesignDepth + 1), false],
    [Array(maxDesignNodes - 1).fill(0), true], [Array(maxDesignNodes).fill(0), false],
  ] as const) {
    assert.equal(!saveProblem(value as ReturnType<typeof defaultDesign>, 100), valid);
    if (valid) assert.doesNotThrow(() => validateDesignComplexity(value));
    else assert.throws(() => validateDesignComplexity(value));
  }
});
