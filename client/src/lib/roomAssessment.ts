import { defaultDesign, type Design, type FurnitureItem } from "../types";
import { cadLevels, cadObjects, executeCadCommand } from "./cadModel";
import { measuredRoomPlanCommand } from "./cadWorkspaceContext";
import { resolveDraft } from "./parametric";
import { catalogEntry } from "./catalog";

export type RoomSize = { width: number; depth: number; thickness: number; height: number; inside: boolean };
export function roomSizes(s: RoomSize) {
  if (![s.width,s.depth,s.height,s.thickness].every(Number.isFinite) || s.width < 2000 || s.depth < 2000 ||
      s.width > 30000 || s.depth > 30000 || s.height < 2200 || s.height > 6000 || s.thickness < 60 || s.thickness > 400)
    throw new Error("Use 2–30 m sides, 2.2–6 m height and 60–400 mm walls.");
  const border = s.thickness * 2;
  const widthMm = s.width + (s.inside ? border : 0);
  const depthMm = s.depth + (s.inside ? border : 0);
  if (widthMm>30000 || depthMm>30000 || ![widthMm,depthMm,s.height,s.thickness].every(Number.isInteger)) throw Error("Use whole millimetres with outside dimensions up to 30 m.");
  return { widthMm, depthMm, clearWidth: widthMm-border, clearDepth: depthMm-border };
}

export function makeRoom(s: RoomSize, split: 0 | 0.5 | 0.6, openings: boolean) {
  const { widthMm, depthMm } = roomSizes(s);
  const base = defaultDesign();
  Object.assign(base.room, { widthMm, depthMm, wallHeightMm: s.height });
  const level = cadLevels(base)[0];
  const result = executeCadCommand(base, measuredRoomPlanCommand(base, level.id, level.elevation, {
    thicknessM: s.thickness/1000, split, openings,
  }));
  if (openings && cadObjects(result).flatMap(o => o.openings ?? []).length !== (split ? 3 : 2))
    throw new Error("The requested openings need more space. Increase the room size or add openings manually.");
  // Replacements must not inherit analyses from the prior project.
  result.cad!.analyses = [];
  result.cad!.roomIntent = {basis:s.inside?"clear":"outside",widthMm:s.width,depthMm:s.depth,thicknessMm:s.thickness,
    wallIds:cadObjects(result).filter(o=>o.kind==="wall").slice(0,4).map(o=>o.id)};
  return result;
}

// Ground-level plan footprints use millimetres with +Z down the page.
// A positive Three.js Y rotation sends the X axis towards negative Z.
export type Footprint = { x:number; z:number; w:number; d:number; rotationDeg:number };
export function walls(design: Design, levelId?: string) {
  const levels = cadLevels(design);
  const level = levels.find(l => l.id === levelId);
  return cadObjects(design).filter(o => o.kind === "wall").flatMap(object => {
    const r = resolveDraft(object, levels);
    if (level && object.family?.levelId ? object.family.levelId !== level.id :
        Math.abs(r.elevation - (level?.elevation ?? 0)) > .0001) return [];
    return [{ object, x: object.x*1000, z: object.z*1000, w:r.width*1000, d:r.depth*1000, rotationDeg:object.rotationDeg }];
  });
}

export function furnitureBox(item: FurnitureItem) {
  const entry = catalogEntry(item.type);
  return { ...item, w:(entry?.w ?? 0)*item.scale, d:(entry?.d ?? 0)*item.scale };
}

function axes(b: Footprint) {
  const a = b.rotationDeg * Math.PI/180;
  return [{ x:Math.cos(a), z:-Math.sin(a) }, { x:Math.sin(a), z:Math.cos(a) }];
}
type Vector = { x:number; z:number };
const dot = (a:Vector,b:Vector) => a.x*b.x + a.z*b.z;
function halfSpan(b:Footprint, axis:Vector) {
  const [along,across] = axes(b);
  return (Math.abs(dot(along,axis))*b.w + Math.abs(dot(across,axis))*b.d)/2;
}
function intersects(a:Footprint,b:Footprint) {
  return [...axes(a),...axes(b)].every(axis =>
    Math.abs(dot(a,axis)-dot(b,axis)) < halfSpan(a,axis)+halfSpan(b,axis)-.001);
}

// A conservative route screen for the generated, single-level rectangular room.
// Every sample represents a 600 mm square. Door clearances reserve both swing directions.
export function assessRoom(d:Design) {
  const intent=d.cad?.roomIntent;
  const all=walls(d);
  const excluded=(reason:string)=>({supported:false,reason,clearWidth:0,clearDepth:0,issues:[] as string[]});
  if(!intent || !Array.isArray(intent.wallIds) || new Set(intent.wallIds).size!==4 || intent.wallIds.length!==4)
    return excluded("Original measurement basis unknown. Review the perimeter manually.");
  if(all.length!==cadObjects(d).filter(o=>o.kind==="wall").length || cadLevels(d).length!==1 ||
     cadObjects(d).some(o=>!["wall","slab"].includes(o.kind) || o.points?.length) || all.length>32 || d.furniture.length>100)
    return excluded("Additional levels, nonrectangular geometry or complex obstacles require manual review.");
  const [n,s,e,w]=intent.wallIds.map(id=>all.find(a=>a.object.id===id));
  if(!n||!s||!e||!w||n.rotationDeg!==0||s.rotationDeg!==0||e.rotationDeg!==90||w.rotationDeg!==90)
    return excluded("A perimeter wall was removed or rotated. Recheck the boundary.");
  const left=w.x+w.d/2,right=e.x-e.d/2,top=n.z+n.d/2,bottom=s.z-s.d/2;
  const clearWidth=right-left,clearDepth=bottom-top;
  const near=(a:number,b:number)=>Math.abs(a-b)<.01;
  if(!(clearDepth>0 && clearWidth>0 && clearDepth<=30000 && clearWidth<=30000) ||
    ![n,s].every(p=>near(p.x-p.w/2,left-w.d)&&near(p.x+p.w/2,right+e.d))||
    ![e,w].every(p=>near(p.z-p.w/2,top)&&near(p.z+p.w/2,bottom)))
    return excluded("Current wall ends do not form the recorded rectangle.");
  const issues:string[]=[];
  const obstacles=d.furniture.filter(f=>f.type!=="rug").map(furnitureBox);
  if(obstacles.some(o=>!o.w||!o.d))return excluded("Unknown furniture dimensions.");
  if(all.some(a=>a.object.visible===false)) issues.push("Hidden walls are included.");
  for(const box of obstacles){
    const dx=halfSpan(box,{x:1,z:0}),dz=halfSpan(box,{x:0,z:1});
    if(box.x-dx<left || box.x+dx>right || box.z-dz<top || box.z+dz>bottom) issues.push(box.name+" crosses the clear perimeter.");
  }
  const barriers:Footprint[]=[...obstacles];
  const targets:Vector[]=[];
  for(const wall of all){
    const [u,v]=axes(wall);
    let start=-wall.w/2;
    const segment=(end:number)=>{
      if(end>start) barriers.push({...wall,w:end-start,x:wall.x+u.x*(start+end)/2,z:wall.z+u.z*(start+end)/2});
    };
    for(const door of [...wall.object.openings??[]].filter(a=>a.kind==="door").sort((a,b)=>a.offsetM-b.offsetM)){
      if(door.sillM!==0) return excluded("Raised thresholds require level review.");
      const off=door.offsetM*1000,width=door.widthM*1000;
      segment(off-width/2);start=off+width/2;
      const x=wall.x+u.x*off,z=wall.z+u.z*off;
      const zone={...wall,x,z,w:width,d:wall.d+2*Math.max(width,900)};
      if(obstacles.some(item=>intersects(item,zone))) issues.push("Door approach or possible swing obstructed at "+wall.object.label);
      for(const side of [-1,1]){
        const step=(wall.d/2+400)*side;
        const target={x:x+v.x*step,z:z+v.z*step};
        if(!intent.wallIds.includes(wall.object.id) || (target.x>left && target.x<right && target.z>top && target.z<bottom)) targets.push(target);
      }
    }
    segment(wall.w/2);
  }
  if(targets.length<2) issues.push("Insufficient door approaches for a connected route check.");
  else {
    const grid=(p:Vector)=>[Math.round((p.x-left)/100),Math.round((p.z-top)/100)];
    const queue=[grid(targets[0])],visited=new Set<number>(),reachable=new Set<number>();
    for(let i=0;i<queue.length;i++){
      const [a,b]=queue[i],key=a*1000+b;
      if(a<3||b<3||a*100>clearWidth-300||b*100>clearDepth-300||visited.has(key))continue;
      visited.add(key);
      const point={x:left+a*100,z:top+b*100,w:600,d:600,rotationDeg:0};
      if(barriers.some(o=>intersects(o,point)))continue;
      reachable.add(key);queue.push([a+1,b],[a-1,b],[a,b+1],[a,b-1]);
    }
    if(targets.some(t=>{const [a,b]=grid(t);return !reachable.has(a*1000+b);})) issues.push("No continuous sampled route between door approaches.");
  }
  return {supported:true,reason:"",clearWidth,clearDepth,issues};
}

export function placementIssues(design:Design, item:FurnitureItem) {
  const b = furnitureBox(item);
  if (![b.x,b.z,b.rotationDeg,b.w,b.d].every(Number.isFinite) || !b.w || !b.d) return ["Choose a valid item and enter both coordinates."];
  const issues = new Set<string>();
  if (Math.abs(b.x)+halfSpan(b,{x:1,z:0}) > design.room.widthMm/2+.001 ||
      Math.abs(b.z)+halfSpan(b,{x:0,z:1}) > design.room.depthMm/2+.001)
    issues.add("Move this item inside the original room boundary.");
  for (const wall of walls(design)) {
    const label = wall.object.label ?? "wall";
    if (intersects(wall,b)) issues.add("Move away from " + label + ".");
    const [axis] = axes(wall);
    for (const hole of wall.object.openings ?? []) {
      if (hole.kind !== "door") continue;
      const offset = hole.offsetM*1000;
      if (intersects(b,{ ...wall, x:wall.x+axis.x*offset, z:wall.z+axis.z*offset, w:hole.widthM*1000, d:wall.d+1800 }))
        issues.add("Keep 900 mm clear at the door on " + label + ". Move this item to the side.");
    }
  }
  for (const other of design.furniture) {
    if (item.id !== other.id && item.type !== "rug" && other.type !== "rug" && intersects(b,furnitureBox(other)))
      issues.add("Check overlap with " + other.name + ".");
  }
  return [...issues];
}

export function suggestPosition(design:Design, item:FurnitureItem) {
  for (const x of [-.25,.25,0,-.34,.34]) for (const z of [-.24,0,.24]) {
    const next = { ...item, x: Math.round(x*design.room.widthMm), z: Math.round(z*design.room.depthMm) };
    if (!placementIssues(design,next).length) return next;
  }
  // Sample the usable centre range, including near-wall gaps missed by the coarse grid.
  const box = furnitureBox(item);
  const dx = Math.floor(design.room.widthMm/2 - halfSpan(box,{x:1,z:0}) - 50);
  const dz = Math.floor(design.room.depthMm/2 - halfSpan(box,{x:0,z:1}) - 50);
  if (dx >= 0 && dz >= 0) {
    for (const x of [-1,1,0,-.5,.5]) for (const z of [-1,1,0,-.5,.5]) {
      const next = { ...item, x:Math.round(x*dx), z:Math.round(z*dz) };
      if (!placementIssues(design,next).length) return next;
    }
  }
  return item;
}

/** Checks used for both the visible preview and its standalone SVG. */
export function planWarnings(design: Design, level: {id:string; elevation:number}) {
  const report = assessRoom(design);
  const notes = new Set<string>();
  if (!report.supported) notes.add(report.reason);
  for (const issue of report.issues) {
    if (issue !== "Hidden walls are included.") notes.add(issue);
  }
  const hidden = walls(design, level.id).filter(w => w.object.visible === false).length;
  if (hidden) notes.add("Hidden walls omitted from this plan: " + hidden + ". Room checks include hidden walls.");
  if (level.elevation === 0) {
    design.furniture.forEach((item, i) => {
      for (const issue of placementIssues(design, item)) {
        notes.add((i + 1) + ". " + item.name + " · " + issue);
      }
    });
  }
  return [...notes];
}

// Use only partitions that fully split an existing rectangle. Stop rather than
// extrapolating through a gap, a rotated partition or an unsupported outline.
export function clearZones(d:Design, report = assessRoom(d)) {
  const intent = d.cad?.roomIntent;
  if (!intent || !report.supported) return [];
  const all = walls(d);
  if (all.some(w=>w.object.visible === false)) return [];
  const [north,south,east,west] = intent.wallIds.map(id=>all.find(w=>w.object.id===id)!);
  const zones = [{x0:west.x+west.d/2,x1:east.x-east.d/2,z0:north.z+north.d/2,z1:south.z-south.d/2}];
  const cuts = all.filter(w=>!intent.wallIds.includes(w.object.id));
  const same = (a:number,b:number)=>Math.abs(a-b) < .01;
  while(cuts.length) {
    let split = false;
    for (const [i,wall] of cuts.entries()) {
      const vertical = wall.rotationDeg===90;
      if (!vertical && wall.rotationDeg!==0) return [];
      const axis = vertical ? wall.x : wall.z;
      const middle = vertical ? wall.z : wall.x;
      const lo = axis-wall.d/2, hi = axis+wall.d/2;
      const index = zones.findIndex(({x0,x1,z0,z1})=>
        lo > (vertical?x0:z0) && hi < (vertical?x1:z1) &&
        same(middle-wall.w/2,vertical?z0:x0) && same(middle+wall.w/2,vertical?z1:x1));
      if(index<0) continue;
      const r=zones[index];
      zones.splice(index,1,...(vertical?[{...r,x1:lo},{...r,x0:hi}]:[{...r,z1:lo},{...r,z0:hi}]));
      cuts.splice(i,1);
      split=true;
      break;
    }
    if(!split) return [];
  }
  let bedroom=0;
  return zones.map(({x0,x1,z0,z1},index)=>{
    const hasBed=d.furniture.some(f=>f.type==="bed" && f.x>x0 && f.x<x1 && f.z>z0 && f.z<z1);
    const name = hasBed ? "Bedroom "+(++bedroom) :
      intent.trialStudyId==="shop" && zones.length===2 ? (index?"Stockroom":"Sales floor") : "Zone "+(index+1);
    return {name,width:x1-x0,depth:z1-z0,area:(x1-x0)*(z1-z0)/1e6,x0,x1,z0,z1};
  });
}

// Show the actual authored study slabs. On the top storey, look down into the
// previous flight. Do not draw a connection where a slab was removed.
export function studyStair(d:Design, levelId?:string) {
  if (d.cad?.roomIntent?.trialStudyId!=="levels") return [];
  const levels=cadLevels(d);
  const i=levels.findIndex(l=>l.id===levelId);
  const source=levels[i===levels.length-1 ? i-1 : Math.max(i,0)];
  if (!source) return [];
  return cadObjects(d).flatMap(obj=>{
    if(obj.kind!=="slab" || obj.visible===false || obj.family?.levelId!==source.id ||
      !/ stair (?:[AB]\d+|landing)$/.test(obj.label??"")) return [];
    const size=resolveDraft(obj,levels);
    return [{x:obj.x*1000,z:obj.z*1000,w:size.width*1000,d:size.depth*1000,
      rotationDeg:obj.rotationDeg,landing:obj.label?.endsWith("landing"),name:obj.label}];
  });
}
