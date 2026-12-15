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
