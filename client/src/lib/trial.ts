import { cadLevels, validateDocument } from "./cadModel";
import { makeRoom } from "./roomAssessment";
import { catalogEntry } from "./catalog";
import type { Design } from "../types";

export const briefs = [
  {id:"one", title:"One-bedroom flat", width:8400,depth:6000, split:.6, goal:"Check the bedroom width and move the sofa clear of the door."},
  {id:"three", title:"Three-bedroom home", width:14400,depth:10200,split:.5, goal:"Compare the three sleeping areas and revise the shared partition."},
  {id:"office", title:"Design office", width:9600,depth:6600,split:.5, goal:"Move a desk, rotate a chair and check the approach to the entrance."},
  {id:"levels", title:"Three-storey block",width:10800,depth:7200,split:.5,goal:"Inspect the three levels, change an upper wall and check the elevation."},
  {id:"shop", title:"Neighbourhood shop",width:12000,depth:7800,split:.6,goal:"Lay out the shop floor and check the stockroom door."}
] as const;
export type Brief = typeof briefs[number];

const custom = {
  id:"custom", title:"Custom practice",
  goal:"Inspect the restored drawing, make a change and review the result."
} as const;
export type GuideBrief = Brief | typeof custom;

// A verified file can be from any studio. Never infer a study from dimensions
// alone or show arbitrary instructions from a recovery file.
export function recoveredBrief(design: Design): GuideBrief {
  const studyId = design.cad?.roomIntent?.trialStudyId;
  return briefs.find(b => b.id === studyId) ?? custom;
}

export function study(b:Brief):Design {
  const d=makeRoom({width:b.width,depth:b.depth,height:2850,thickness:120,inside:false},b.split,true);
  // Carried in the checksummed design and in-memory versions, without feedback.
  d.cad!.roomIntent!.trialStudyId = b.id;
  const add=(type:string,x:number,z:number)=>{
    const entry=catalogEntry(type);
    if (!entry) throw Error("Unknown product");
    d.furniture.push({id:crypto.randomUUID(),type,name:entry.name,x,z,rotationDeg:0,scale:1,finish:"satin",color:"#53796e"});
  };
  if (b.id==="one") { add("compact-sofa",-2350,-1450);add("bed",3000,-800); }
  if (b.id==="three") {
    const partition=d.drafts![5];
    partition.openings=[-3.36,0,3.36].map(offsetM=>({...partition.openings![0],id:crypto.randomUUID(),offsetM}));
    for (const z of [-1.68,1.68]) d.drafts!.push({...partition,id:crypto.randomUUID(),
      label:"Bedroom divider",x:3.57,z,rotationDeg:0,w:7.02,openings:[]});
    for (const z of [-3360,0,3360]) add("bed",4600,z);
    add("compact-sofa",-3800,-1900);
  }
  if (b.id==="office") for (const x of [-2400,2400]) {add("desk",x,-1450);add("office-chair",x,-450);}
  if (b.id==="shop") {add("desk",3600,-1500);add("armchair",-4100,-2070);}
  if (b.id==="levels") {
    const base=cadLevels(d)[0];
    const levels=[0,1,2].map(i=>({...base,id:i?"study-"+i:base.id,name:["Ground","First","Second"][i],floorHeight:3,elevation:i*3}));
    d.cad!.levels=levels;
    const ground=[...d.drafts!];
    for (const level of levels.slice(1)) for(const item of ground) {
      d.drafts!.push({...item,id:crypto.randomUUID(),label:level.name+" · "+item.label,
        elevationM:(item.elevationM??0)+level.elevation,
        family:{...item.family!,levelId:level.id},
        openings:item.openings?.filter(o=>o.kind!=="door"||item===ground[5]).map(o=>({...o,id:crypto.randomUUID()}))});
    }
  }
  validateDocument(d);
  return d;
}

export const tasks=["Inspect dimensions","Revise the design","Review and recover"] as const;
export type Outcome="Not attempted"|"Completed alone"|"Completed with help"|"Blocked"|"Abandoned";
export const outcomes:Outcome[]=["Not attempted","Completed alone","Completed with help","Blocked","Abandoned"];

export const help=[
  ["Measure a wall","Choose an object in Model explorer. Open Dimensions in Guided mode. Edit Length, then press Enter. Switch units to check the same wall."],
  ["Check floor area","Room check shows the inside rectangle before partitions. Check each wall and opening before relying on an area."],
  ["Move or rotate furniture","Choose Furnish and add or select a piece. Tap the plan or enter X and Z in millimetres. Rotate and choose Apply furniture. Inspect clearance warnings."],
  ["Undo a change","Use Undo or Redo on the modelling toolbar. To compare options, keep a named version before editing, then open Compare plans."],
  ["Save or recover","Keep in tab lasts until you leave. In Storage, download a recovery file. Keep a copy of current edits before restoring. Files are readable by anyone who can open them."],
  ["Present a design","In Client preview choose the level to share. Download the unscaled SVG for discussion. Use the project documentation tools for issued sheets."],
  ["Work without a mouse","Use Tab and Shift+Tab, Enter to activate and Escape to close a dialog. Select an object in the explorer and enter numeric dimensions or position."],
  ["Resolve a blocked task","Pause the task. During a scheduled session, tell the facilitator what happened without showing private information. Do not send files, passwords or codes."],
];
export function trialReport(brief:GuideBrief, results:Outcome[], elapsedMs:number, errors:number, rating:number, reuse:string, note:string) {
  if (results.length!==tasks.length || !results.every(x=>outcomes.includes(x))) throw Error("Invalid task record");
  if(!Number.isInteger(rating)||rating<1||rating>10)throw Error("Choose a rating from 1 to 10.");
  return {format:"groundwork-trial-1",brief:brief.id,seconds:Math.max(0,Math.round(elapsedMs/1000)),
    tasks:tasks.map((task,index)=>({task,result:results[index]})),errors,rating,reuse,note:note.trim().slice(0,800)};
}
