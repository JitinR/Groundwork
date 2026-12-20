import { cadLevels, validateDocument } from "./cadModel";
import { makeRoom } from "./roomAssessment";
import { catalogEntry } from "./catalog";
import type { Design } from "../types";

export const briefs = [
  {id:"one", title:"One-bedroom flat", width:8400,depth:6000, split:.6, goal:"Check the bedroom width. Move the sofa 600 mm right, from X −2350 to −1750 mm. Apply and check the route again."},
  {id:"three", title:"Three-bedroom home", width:14400,depth:10200,split:.5, goal:"Compare the three sleeping areas and revise the shared partition."},
  {id:"office", title:"Design office", width:9600,depth:6600,split:.5, goal:"Move a desk, rotate a chair and check the approach to the entrance."},
  {id:"levels", title:"Three-storey block",width:10800,depth:7200,split:.5,goal:"Compare the two stair flights and landing at each rise. Inspect the upper wall in section and check the level elevation. Stair parts are concept slabs only."},
  {id:"shop", title:"Neighbourhood shop",width:12000,depth:7800,split:.6,goal:"Move the sales counter on the left. Check the door to the stockroom on the right."}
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
  const add=(type:string,x:number,z:number,name?:string)=>{
    const entry=catalogEntry(type);
    if (!entry) throw Error("Unknown product");
    d.furniture.push({id:crypto.randomUUID(),type,name:name??entry.name,x,z,rotationDeg:0,scale:1,finish:"satin",color:"#53796e"});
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
  if (b.id==="shop") {
    add("kitchen-island",-1600,-1600,"Sales counter");
    add("bookshelf",-4300,-2150,"Display rack");
    add("bookshelf",3750,-2000,"Stockroom shelving");
  }
  if (b.id==="levels") {
    const base=cadLevels(d)[0];
    const levels=[0,1,2].map(i=>({...base,id:i?"study-"+i:base.id,name:["Ground","First","Second"][i],floorHeight:3,elevation:i*3}));
    d.cad!.levels=levels;
    const ground=[...d.drafts!];
    const slab=ground[0];
    // Model each flight and its intermediate landing as individual concept
    // slabs. The upper floor has an actual opening, not a drawn stair symbol.
    const part=(level:typeof base,label:string,x:number,z:number,w:number,depth:number,top:number,h:number)=>{
      const offset=top-h;
      d.drafts!.push({...slab,id:crypto.randomUUID(),label,x,z,w,d:depth,h,
        elevationM:level.elevation+offset,
        family:{...slab.family!,levelId:level.id,instanceParameters:{baseOffset:offset}}});
    };
    for (const level of levels.slice(1)) for(const item of ground) {
      if(item===slab){
        // The opening spans X 0.9..3.5 m and Z -1.8..1.8 m.
        part(level,level.name+" west slab",-2.25,0,6.3,7.2,0,.15);
        part(level,level.name+" east slab",4.45,0,1.9,7.2,0,.15);
        part(level,level.name+" arrival landing",2.2,-2.7,2.6,1.8,0,.15);
        part(level,level.name+" south slab",2.2,2.7,2.6,1.8,0,.15);
        continue;
      }
      d.drafts!.push({...item,id:crypto.randomUUID(),label:level.name+" · "+item.label,
        elevationM:(item.elevationM??0)+level.elevation,
        family:{...item.family!,levelId:level.id},
        openings:item.openings?.filter(o=>o.kind!=="door"||item===ground[5]).map(o=>({...o,id:crypto.randomUUID()}))});
    }
    for (const level of levels.slice(0,-1)) {
      const name=level.name+" stair";
      for (let i=0;i<8;i++) {
        part(level,name+" A"+(i+1),1.55,-1.65+i*.3,1.3,.3,(i+1)/6,.1);
        part(level,name+" B"+(i+1),2.85,.45-i*.3,1.3,.3,1.5+(i+1)/6,.1);
      }
      part(level,name+" landing",2.2,1.2,2.6,1.2,1.5,.15);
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
  ["Check floor area and bedroom width","Open Room check. In rectangular studies, compare the clear areas between wall faces. Check the bedroom dimensions before and after moving the divider."],
  ["Edit a door or window","In Model explorer choose its wall, then open the inspector. Select the opening and edit Opening width or Opening height. Press Enter and review the result in Client preview."],
  ["Stairs and landings","Use Client preview to compare levels. A stair study illustrates the route only. The studio does not verify headroom, egress or structural support. Ask the architect to review these separately."],
  ["Email code (OTP)","Choose Email code on the sign-in page. Use the newest message. Paste six digits, including any leading zero. Wait for the resend timer before requesting another code. Never share a code."],
  ["Move or rotate furniture","Open Furnish. Select the numbered sofa, desk or chair on the plan or in Selected furniture. Click open space to move it or enter X and Z in millimetres. Rotate and choose Apply furniture. Inspect clearance warnings."],
  ["Undo a change","Use Undo or Redo on the modelling toolbar. To compare options, keep a named version before editing, then open Compare plans."],
  ["Save or recover","Keep in tab lasts until reload or sign-out. In Storage, download a recovery file. To restore it, choose Open recovery file, check the study name and open the verified copy. Keep a copy of current edits before restoring. Files are readable by anyone who can open them."],
  ["Present a design","To export, open Client preview and choose the level to share. Download the unscaled SVG for discussion. Use the project documentation tools for issued sheets."],
  ["Work without a mouse","Use Tab and Shift+Tab, Enter to activate and Escape to close a dialog. Select an object in the explorer and enter numeric dimensions or position."],
  ["Resolve a blocked task","Pause the task. During a scheduled session, tell the facilitator what happened without showing private information. Do not send files, passwords or codes."],
];
export function trialReport(brief:GuideBrief, results:Outcome[], elapsedMs:number, errors:number, rating:number, reuse:string, note:string) {
  if (results.length!==tasks.length || !results.every(x=>outcomes.includes(x))) throw Error("Invalid task record");
  if(!Number.isInteger(rating)||rating<1||rating>10)throw Error("Choose a rating from 1 to 10.");
  return {format:"groundwork-trial-1",brief:brief.id,seconds:Math.max(0,Math.round(elapsedMs/1000)),
    tasks:tasks.map((task,index)=>({task,result:results[index]})),errors,rating,reuse,note:note.trim().slice(0,800)};
}
