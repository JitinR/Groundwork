import assert from "node:assert/strict";
import test from "node:test";
import { defaultInfra, computeInfraTakeoff, highwayPlanDimensions } from "../src/lib/infra";

test("F01 formation, pavement and clearance have distinct dimensional bases", () => {
  for (const lanes of [2, 4, 5, 6, 12]) for (const medianM of [0, 3]) {
    const d = defaultInfra("highway");
    const h = d.highway = { ...d.highway!, lanes, medianM };
    const pavement = lanes * h.laneWidthM + 2 * h.shoulderM;
    const rows = computeInfraTakeoff(d).items;
    const row = (key: string) => rows.find(v => v.key === key)!;
    assert.equal(row("subgrade").qty, (pavement + medianM + 6) * 800);
    assert.equal(row("clearance").qty, pavement * 800 * 0.15);
    assert.match(row("clearance").basis, /15% provisional/);
    assert.ok(row("subgrade").basis.includes(highwayPlanDimensions(h).formation + " m × 800 m"));
  }
});
import { defaultDesign } from "../src/types";
import { planningForRoom, buildMepReport } from "../src/lib/mep";
import { syncRoomPlanning } from "../src/lib/roomPlanning";

test("F02 link new rooms, preserve independent zones, disclose stale inputs and relink", () => {
  const d = defaultDesign();
  Object.assign(d.room,{widthMm:7200,depthMm:5300,wallHeightMm:2900});
  const {mep} = planningForRoom(d.mep,d.room);
  assert.equal(mep.planning?.areaM2,38.16);
  assert.match(buildMepReport(mep,d.room),/664 m³\/h/);
  const room = {...d.room,widthMm:9000,depthMm:6000,wallHeightMm:3200};
  assert.equal(syncRoomPlanning({...d,room,mep}).mep!.planning!.areaM2,54);
  for (const planningSource of [undefined,"manual"] as const) {
    const zone = {...mep,planningSource};
    assert.match(buildMepReport(zone,room),/differs from the room/);
    assert.equal(planningForRoom(zone,room).mep.planning?.areaM2,38.16);
    assert.equal(planningForRoom({...zone,planningSource:"room"},room).mep.planning?.ceilingHeightM,3.2);
    assert.equal(zone.planning?.ceilingHeightM,2.9);
  }
});
import { splitOpeningContacts } from "../src/lib/openingContacts";
import { BoxGeometry } from "three";
import type { GeometryMesh } from "../src/lib/meshGeometry";
import type { MeshClash } from "../src/lib/meshClash";
function block(id:string, width:number, x=0):GeometryMesh {
  const shape = new BoxGeometry(width,2,0.18).translate(x,0,0);
  const positions:number[]=[], indices:number[]=[];
  const ids = new Map<string, number>();
  for (const i of shape.index!.array) {
    const xyz = Array.from(shape.attributes.position.array.slice(3*i,3*i+3));
    if (!ids.has(xyz.join())) {ids.set(xyz.join(),ids.size);positions.push(...xyz)}
    indices.push(ids.get(xyz.join())!);
  }
  return {id, sourceId:id, positions, indices,material:{color:[1,1,1],emission:[0,0,0],model:"diffuse",ior:1}};
}
test("F03 require relationship and actual fit. Misplaced fill and unrelated obstruction stay visible",()=>{
 const wall=block("wall",5), cut=block("cut",1);
 const raw:MeshClash[]=["door","pipe"].map(b=>({a:"wall",b,meshA:"wall",meshB:b,kind:"surface-intersection",point:[0,0,0]}));
 const run=(x:number)=>splitOpeningContacts([wall,cut,block("door",1,x),block("pipe",.1)],raw,1e-6);
 assert.equal(run(0).clashes.length,2);
 cut.opening={hostId:"wall",fillId:"door"};
 assert.equal(run(0).openingContacts.length,1);
 assert.equal(run(0).clashes[0].b,"pipe");
 assert.equal(run(.05).clashes.length,2);
});
import { planDistance } from "../src/lib/planMeasure";
test("F04 plan distance uses both ground coordinates with no elevation or sign bias",()=>{
 assert.equal(planDistance({x:-3,z:1},{x:0,z:-3}),5);
 assert.equal(planDistance({x:20,z:1},{x:0,z:1}),20);
 assert.equal(planDistance({x:0,z:9},{x:0,z:9}),0);
});
import { nextWallOpening } from "../src/lib/wallOpening";
test("F05 distinguish windows, doors and unfilled voids without overwriting the host",()=>{
 const door=nextWallOpening("door",8,3)!;
 const window=nextWallOpening("window",8,3,[door])!;
 const cut=nextWallOpening("void",8,3,[door,window])!;
 assert.ok(window.sillM>0 && window.kind==="window");
 assert.ok(Math.abs(window.offsetM)>(door.widthM+window.widthM)/2);
 assert.equal(door.sillM,0);
 assert.equal(cut.kind,"void");
 assert.equal(nextWallOpening("door",1,3,[door]),null);
});
import { highwayLaneSplit } from "../src/lib/infra";
test("F06 integer lanes two through twelve remain whole on both sides",()=>{
 const h=defaultInfra("highway").highway!;
 for(let lanes=2;lanes<=12;lanes++){
  const {left,right,divider}=highwayLaneSplit({...h,lanes});
  assert.equal(left+right,lanes*h.laneWidthM);
  assert.equal(left/h.laneWidthM,Math.floor(lanes/2));
  assert.equal(Math.abs(divider),lanes%2*h.laneWidthM/2);
 }
});
import { placementIssues, suggestPosition } from "../src/lib/roomAssessment";
test("F07 three seats clear each other and an impossibly small room reports an issue",()=>{
 const design=defaultDesign();
 for(const type of ["sofa","compact-sofa","armchair"]) {
   const f=suggestPosition(design,{type,id:type,name:type,x:0,z:0,rotationDeg:0,scale:1,mount:"floor",color:"#555555"});
   assert.deepEqual(placementIssues(design,f),[]);
   design.furniture.push(f);
 }
 design.room.widthMm=900;
 assert.ok(placementIssues(design,design.furniture[0]).length);
});
import { dependsOnMetadata } from "../src/lib/bimValidation";
test("F08 direct wall names remain assessable but ambiguous attributes, types and properties do not pass",()=>{
 const wall={kind:"entity",name:"IFCWALL"} as const;
 assert.equal(dependsOnMetadata([wall,{kind:"attribute",name:"Name"}]),false);
 assert.equal(dependsOnMetadata([wall,{kind:"property",name:"FireRating"}]),true);
 assert.equal(dependsOnMetadata([{...wall,predefinedType:"SOLIDWALL"}]),true);
 assert.equal(dependsOnMetadata([wall,{kind:"attribute",name:"PredefinedType"}]),true);
});
import { briefs, study } from "../src/lib/trial";
import { cadLevels } from "../src/lib/cadModel";
import { walls } from "../src/lib/roomAssessment";
test("F09 plans preserve independent levels and wall dimensions",()=>{
 const design=study(briefs.find(b=>b.id==="levels")!);
 const [ground,first,second]=cadLevels(design);
 const top=walls(design,second.id)[0].object;
 top.w-=.2;
 assert.equal(walls(design,second.id).length,5);
 assert.ok(walls(design,ground.id).every(w=>w.object.id!==top.id));
 assert.equal(walls(design,first.id)[0].w,10800);
 assert.equal(Math.round(walls(design,second.id)[0].w),10600);
});
import { occupiedFreeSlot } from "../src/lib/billing";
test("F11 only active owned personal projects count. Expired paid plans use the free allowance",()=>{
 const active={personalOwner:true,archived:false};
 const projects=[{personalOwner:false,archived:false},{personalOwner:true,archived:true},active];
 assert.equal(occupiedFreeSlot({plan:"free",planExpiresAt:null},projects),active);
 assert.equal(occupiedFreeSlot({plan:"pro",planExpiresAt:1},projects),active);
 assert.equal(occupiedFreeSlot({plan:"studio",planExpiresAt:null},projects),undefined);
 assert.equal(occupiedFreeSlot({plan:"free",planExpiresAt:null},projects.slice(0,2)),undefined);
});

import { produceGeometryChunks, geometryChunkSourceMatches } from "../src/lib/geometryChunkProducer";
test("F03 preserve opening links in exact partitions, with and without a fill", async () => {
  const wall = block("wall", 5), cut = block("cut", 1), unfilled = block("unfilled", 1);
  cut.opening = {hostId: "wall", fillId: "door"};
  unfilled.opening = {hostId: "wall"};
  const scene = {version: 1, units: "m", meshes: [wall, cut, block("door",1), unfilled],
    camera: {position:[0,0,5], target:[0,0,0], up:[0,1,0], fov:50}, warnings:[]};
  const pkg = await produceGeometryChunks(scene);
  const source = JSON.parse(await pkg.source.blob.text());
  for (const restored of [source, JSON.parse(await pkg.chunks[0].blob.text()), pkg.chunks[0].scene]) {
    assert.deepEqual(restored.meshes[1].opening, cut.opening);
    assert.deepEqual(restored.meshes[3].opening, unfilled.opening);
    assert.equal(Object.hasOwn(restored.meshes[0],"opening"), false);
  }
  assert.equal((await produceGeometryChunks(source)).source.sha256, pkg.source.sha256);
  cut.opening.fillId = "different";
  assert.equal(await geometryChunkSourceMatches(pkg, scene), false);
  assert.ok(Object.isFrozen(pkg.sourceScene.meshes[1].opening));
  Object.defineProperty(cut.opening,"other",{value:1});
  await assert.rejects(produceGeometryChunks(scene), /opening relationship/);
});
