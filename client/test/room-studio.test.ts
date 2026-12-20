import assert from "node:assert/strict";
import test from "node:test";
import { Box3, Vector3 } from "three";
import { briefs, study } from "../src/lib/trial";
import { cadLevels, cadObjects, executeCadCommand } from "../src/lib/cadModel";
import { buildFurniture } from "../src/lib/catalog";
import { dimension, placeDimensions } from "../src/lib/cadDimensions";
import { layoutChanges, readDrawing } from "../src/lib/localDrawing";
import { makeRoom, placementIssues, planWarnings, roomSizes, suggestPosition, walls } from "../src/lib/roomAssessment";

const measure = {width:6000,depth:4000,thickness:120,height:2700,inside:true};
const sofa = { id:"s1", type:"compact-sofa", name:"Compact sofa", color:"#53796e", rotationDeg:0, x:0,z:0,scale:1 };

test("inside and outside are different measurements and survive persistence",()=>{
  for (const inside of [true,false]) {
    const size = {...measure,inside};
    const model = readDrawing(JSON.stringify(makeRoom(size,0,false)));
    const sizes = roomSizes(size);
    assert.deepEqual([sizes.clearWidth,sizes.clearDepth],inside?[6000,4000]:[5760,3760]);
    assert.deepEqual([model.room.widthMm,model.room.depthMm],inside?[6240,4240]:[6000,4000]);
    assert.equal(cadObjects(model).length,5);
    assert.ok(walls(model).every(w=>!w.object.openings && w.d===120));
    const east = walls(model).find(w=>w.object.label?.startsWith("East"))!;
    assert.equal(east.w,sizes.clearDepth);
    assert.equal(east.x*2-east.d,sizes.clearWidth);
  }
  for (const thickness of [-1,0,401,NaN,Infinity]) assert.throws(()=>makeRoom({...measure,thickness},0,false));
  assert.throws(()=>makeRoom({...measure,width:2000},.6,true),/more space/);
});

test("a guide split is at 60% and locked walls prevent replacement",()=>{
  const original = makeRoom({...measure,inside:false},.6,false);
  assert.ok(Math.abs(walls(original).find(w=>w.object.label==="Interior partition")!.x-600)<1e-7);
  const locked = executeCadCommand(original,{type:"modify",id:walls(original)[0].object.id,patch:{locked:true}});
  assert.throws(()=>executeCadCommand(locked,{type:"replace",next:makeRoom(measure,0,false)}),/locked/);
});

test("compact sofa mesh, pose, wall and door clearance agree",()=>{
  const size = new Box3().setFromObject(buildFurniture(sofa)).getSize(new Vector3());
  assert.deepEqual(size.toArray().map(n=>Math.round(n*1000)),[1800,800,850]);
  const room = makeRoom(measure,0,true);
  assert.match(placementIssues(room,{...sofa,z:1400}).join(" "),/900 mm/);
  assert.deepEqual(placementIssues(room,{...sofa,x:2400,rotationDeg:90}),[]);
  assert.match(placementIssues(room,{...sofa,x:2400}).join(" "),/East perimeter/);
  const divided = makeRoom(measure,.5,true);
  assert.match(placementIssues(divided,sofa).join(" "),/Interior partition/);
  const placed = suggestPosition(divided,sofa);
  assert.deepEqual(placementIssues(divided,placed),[]);
  divided.furniture.push(placed);
  assert.match(placementIssues(divided,{...placed,id:"s2"}).join(" "),/overlap/);
});

test("labels stay in bounds at coincident and off-screen anchors",()=>{
  for (const width of [160,210,320,390,760,768,899,900,1280]) for (const x of [-200,width/2,width+200]) {
    const boxes = placeDimensions([86,76,80].map(w=>({x,y:5,w,h:22})),width,240);
    for(const a of boxes) {
      assert.ok(a.x>=a.w/2 && a.x<=width-a.w/2 && a.y>=a.h/2 && a.y<=240-a.h/2);
      for(const b of boxes) if(b!==a) assert.ok(Math.abs(a.x-b.x)>=(a.w+b.w)/2 || Math.abs(a.y-b.y)>=(a.h+b.h)/2);
    }
  }
  assert.deepEqual((["m","mm","ft"] as const).map(unit=>dimension(3.76,unit)),["3.76","3760","12.336"]);
});

test("option summary identifies movement direction and furniture finishes",()=>{
  const a=makeRoom(measure,.5,false);
  a.furniture.push({...sofa,finish:"matte"});
  const b=structuredClone(a);
  cadObjects(b).find(w=>w.label==="Interior partition")!.x += .3048;
  b.furniture[0].finish="satin";
  assert.deepEqual(layoutChanges(a,b),["Interior partition moved 304.8 mm right","Compact sofa finish changed from matte to satin"]);
});

test("client plan checks include placement, broken boundary and hidden wall warnings", () => {
  const office = study(briefs[2]), ground = cadLevels(office)[0];
  assert.deepEqual(planWarnings(office, ground), []);
  office.furniture[0].x = 12000;
  assert.ok(planWarnings(office, ground).some(w => /1\. Desk .*inside the original room boundary/.test(w)));
  office.furniture[0].x = -2400;
  const west = walls(office).find(w => w.object.label === "West perimeter wall")!.object;
  const short = executeCadCommand(office, {type:"modify", id:west.id, patch:{w:4}});
  assert.ok(planWarnings(short, ground).some(w => w.includes("do not form the recorded rectangle")));
  const hidden = executeCadCommand(office, {type:"modify", id:west.id, patch:{visible:false}});
  assert.ok(planWarnings(hidden,ground).some(w => /Hidden walls omitted/.test(w)));
  assert.deepEqual(planWarnings(office,ground), []);
});

test("a review on another floor excludes ground floor furniture checks", () => {
  const block = study(briefs[3]);
  block.furniture.push({...sofa, x:20000});
  const [ground, first] = cadLevels(block);
  assert.ok(planWarnings(block,ground).some(w => /Compact sofa/.test(w)));
  assert.ok(planWarnings(block,first).every(w => !w.includes('sofa')));
  assert.ok(planWarnings(block,first).some(w => /manual review/.test(w)));
});

test("Concept PDF contains numbered furniture, dimensions and visible review notes",async()=>{
  const {buildConceptPdf}=await import("../src/lib/sheets");
  const office=study(briefs[2]),ground=cadLevels(office)[0];
  const pdf=()=>new TextDecoder().decode(buildConceptPdf(office,ground.id));
  const clean=pdf();
  assert.match(clean,/^%PDF/);
  assert.ok(clean.includes("(FURNITURE SCHEDULE)"));
  for(const [i,item] of office.furniture.entries()) assert.ok(clean.includes("("+ (i+1)+". "+item.name+")"));
  assert.equal((clean.match(/\(\d\) Tj ET/g)??[]).length,4);
  assert.doesNotMatch(clean,/REVIEW ONLY/);
  office.furniture[0].x=12000;
  const review=pdf();
  assert.match(review,/REVIEW ONLY/);
  assert.match(review,/clear perimeter/);
  assert.match(review,/X 12000/);
  const block=study(briefs[3]),upper=cadLevels(block)[2];
  const upperSheet=new TextDecoder().decode(buildConceptPdf(block,upper.id));
  assert.match(upperSheet,/Floor elevation 6 m/);
  assert.match(upperSheet,/REVIEW ONLY/);
  assert.doesNotMatch(upperSheet,/FURNITURE SCHEDULE/);
});
