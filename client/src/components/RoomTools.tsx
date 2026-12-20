import { useRef, useState } from "react";
import type { Design, FurnitureItem } from "../types";
import { CATALOG, furnitureMount } from "../lib/catalog";
import { dimension, factor, type Unit } from "../lib/cadDimensions";
import { cadLevels, cadObjects } from "../lib/cadModel";
import { download, downloadBlob } from "../lib/download";

import { makeRoom, placementIssues, planWarnings, roomSizes, suggestPosition, walls, type RoomSize } from "../lib/roomAssessment";
import { RoomPlan } from "./RoomPlan";
import { Button, Input, Modal } from "./ui";

export type RoomTool = "measure" | "furnish" | "share";
type Props = { checkpoint?:()=>boolean; temporary?:boolean; tool:RoomTool; design:Design; unit:Unit; close:()=>void; apply:(next:Design,unit:Unit)=>boolean };
const options = CATALOG.filter(c => furnitureMount(c.id)==="floor");
const selectStyle = "block w-full min-w-0 rounded-lg border border-slate-500 bg-transparent p-2 text-sm";
const grid = "grid grid-cols-1 gap-3 min-[375px]:grid-cols-2";
const numericGrid = "grid grid-cols-2 items-end gap-x-3 gap-y-2 [&_input]:min-w-0 [&_label]:min-w-0";
function guide() {
  if (!location.hash.startsWith("#room?")) return null;
  const params = new URLSearchParams(location.hash.slice(6));
  const width = Number(params.get("w"))*1000, depth = Number(params.get("d"))*1000;
  const unit = params.get("unit");
  const split = params.get("split");
  if (!(width>=2000 && width<=30000 && depth>=2000 && depth<=30000) ||
      !(unit==="m" || unit==="ft" || unit==="mm") || !(split==="none" || split==="half" || split==="sixty")) return null;
  return {width, depth, unit:unit as Unit, split:split==="half" ? 0.5 : split==="sixty" ? 0.6 : 0};
}

function Measure({design,unit,apply,checkpoint,temporary}:Props) {
  const [fromGuide] = useState(guide);
  const [display,setDisplay] = useState(fromGuide?.unit ?? unit);
  const [size,setSize] = useState<RoomSize>({ width:fromGuide?.width ?? 6000, depth:fromGuide?.depth ?? 4000,
    height:fromGuide ? 3000 : 2700, thickness:120, inside:!fromGuide });
  const [split,setSplit] = useState(fromGuide?.split ?? 0);
  const [openings,setOpenings] = useState(false);
  const [error,setError] = useState("");
  const fmt = (v:number) => dimension(v/1000,display);
  let sizes, warning = "";
  try { sizes = roomSizes(size); } catch(e) { warning = (e as Error).message; }
  function create() {
    try {
      if (cadObjects(design).some(o=>o.locked)) throw new Error("Unlock existing objects before replacing this drawing.");
      const next = makeRoom(size,split as 0|.5|.6,openings);
      // Store a separate checkpoint before touching the editor or its undo history.
      if (!checkpoint?.()) throw Error("Could not keep a version. Download your drawing before retrying.");
      if (!apply(next,display)) setError("Could not replace the drawing. Check for locked objects.");
    } catch (e) { setError((e as Error).message); }
  }
  return <div className="space-y-2 sm:space-y-4" onChange={()=>setError("")}>
    <p>Measurements round to the nearest millimetre.</p><p>{fromGuide ? "Guide outline · originally measured outside." : "Which faces did you measure?"}</p>
    <div className={grid}>
      <label>Measurement basis<select className={selectStyle} value={size.inside?"inside":"outside"} onChange={e=>setSize({...size,inside:e.target.value==="inside"})}>
        <option value="inside">Inside faces</option><option value="outside">Outside faces</option>
      </select></label>
      <label>Room units<select className={selectStyle} value={display} onChange={e=>setDisplay(e.target.value as Unit)}>
        <option value="m">Metres</option><option value="mm">Millimetres</option><option value="ft">Feet</option>
      </select></label>
    </div>
    <div className={numericGrid}>
      {(["width","depth","height","thickness"] as const).map(field=>{
        const wall = field==="thickness";
        return <Input key={field+display} label={(wall?"Wall thickness":("Room "+field))+" ("+(wall?"mm":display)+")"} type="number" step="any" defaultValue={Number.isFinite(size[field]) ? wall?size[field]:fmt(size[field]):""}
            onChange={e=>setSize({...size,[field]:Math.round(e.target.valueAsNumber*(wall?1:1000/factor(display)))})}/>;
      })}
    </div>
    {sizes ? <div className="rounded-xl bg-emerald-500/10 p-3" aria-live="polite">
      <strong>Inside {fmt(sizes.clearWidth)} × {fmt(sizes.clearDepth)} {display}</strong> · before partitions
      <p>Outside {fmt(sizes.widthMm)} × {fmt(sizes.depthMm)} {display}</p>
    </div> : <p role="alert">{warning}</p>}
    <label className="block">Partition<select className={selectStyle} value={split} onChange={e=>setSplit(Number(e.target.value))}>
      <option value="0">None · open room</option><option value="0.5">50 / 50</option><option value="0.6">60 / 40</option>
    </select></label>
    <label className="block"><input type="checkbox" checked={openings} onChange={e=>setOpenings(e.target.checked)}/> {split?"Include window and both doors":"Include window and entry door"}</label>
    <p className="text-xs leading-5">{temporary ? "Versions are temporary and disappear on reload." : "A copy stays in Versions on this device."} Undo restores it in one step.</p>
    {error && <p role="alert">{error}</p>}
    <Button className="w-full sm:w-auto" disabled={!sizes} onClick={create}>Create room</Button>
  </div>;
}

function Furnish({design,unit,apply}:Props) {
  const [items,setItems] = useState(design.furniture);
  const [selected,setSelected] = useState(items[0]?.id);
  const [choice,setChoice] = useState("compact-sofa");
  const [error,setError] = useState("");
  const current = items.find(f=>f.id===selected);
  const draft = {...design,furniture:items};
  const entry = options.find(c=>c.id===choice)!;
  const valid = items.every(f=>Number.isFinite(f.x)&&Number.isFinite(f.z));
  const issues = current ? placementIssues(draft,current) : [];
  function patch(data:Partial<FurnitureItem>) {
    setItems(items.map(f=>f.id===selected?{...f,...data}:f));
  }
  function add() {
    const f = suggestPosition(draft,{ id:crypto.randomUUID(),type:entry.id,name:entry.name,x:0,z:0,
      scale:1,rotationDeg:0,color:entry.defaultColor,finish:"matte",mount:"floor" });
    setItems([...items,f]); setSelected(f.id);
  }
  return <div className="space-y-3">
    <div className="flex items-end gap-2"><label className="min-w-0 flex-1">Floor furniture
      <select className={selectStyle} value={choice} onChange={e=>setChoice(e.target.value)}>
        {options.map(c=><option value={c.id} key={c.id}>{c.name} · {c.w} × {c.d} mm</option>)}
      </select></label><Button onClick={add} disabled={!valid}>Add item</Button></div>
    {current && <p><strong aria-live="polite">Selected {items.indexOf(current)+1}. {current.name}</strong>
      {valid ? " · Select a numbered item. Click open space to move it, or enter offsets below." :
        " · Finish both offsets before selecting another item."}</p>}
    <RoomPlan design={valid?draft:{...draft,furniture:items.filter(f=>f!==current)}} unit={unit} selected={selected} onSelect={valid?setSelected:undefined} onPlace={current?(x,z)=>patch({x,z}):undefined}/>
    {current && <>
      <label className="block">Selected furniture<select className={selectStyle} value={selected} disabled={!valid} onChange={e=>setSelected(e.target.value)}>
        {items.map((f,i)=><option key={f.id} value={f.id}>{i+1}. {f.name}</option>)}
      </select></label>
      <div className={numericGrid}>
        {(["x","z"] as const).map(k=><Input key={k} label={(k==="x"?"X · right":"Z · down")+" (mm)"} type="number" step="any" value={Number.isFinite(current[k])?current[k]:""} onChange={e=>patch({[k]:e.target.valueAsNumber})}/>)}
        <label>Finish<select className={selectStyle} value={current.finish ?? "satin"} onChange={e=>patch({finish:e.target.value as FurnitureItem["finish"]})}>
          {["matte","satin","glossy","metallic","glass"].map(v=><option key={v}>{v}</option>)}
        </select></label>
        <label>Colour<input className="block h-10 w-full" type="color" value={current.color} onChange={e=>patch({color:e.target.value})}/></label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={()=>patch({rotationDeg:(current.rotationDeg+90)%360})}>Rotate 90°</Button>
        <Button variant="secondary" onClick={()=>{const rest=items.filter(f=>f!==current);setItems(rest);setSelected(rest[0]?.id);}}>Remove item</Button>
      </div>
      {issues.length>0 && <div role="alert">{issues.map(msg=><p key={msg}>{msg}</p>)}</div>}
    </>}
    <p>Ground floor only. Escape discards edits. After applying, use Undo to restore the previous layout. Review each placement before sharing.</p>
    {error && <p role="alert">{error}</p>}
    <Button disabled={!valid || items===design.furniture} onClick={()=>{if (!apply(draft,unit)) setError("Could not apply furniture. Your drawing is unchanged.");}}>Apply furniture</Button>
  </div>;
}

function Share({design,unit}:Props) {
  const ref = useRef<SVGSVGElement>(null);
  const [pdfError,setPdfError]=useState("");
  const [printing,setPrinting]=useState(false);
  const levels = cadLevels(design);
  const [levelId, setLevelId] = useState(() => (levels.find(l => l.elevation === 0) ?? levels[0]).id);
  const level = levels.find(l => l.id === levelId) ?? levels[0];
  const furniture = level.elevation === 0 ? design.furniture : [];
  const warnings = planWarnings(design,level);
  const review = warnings.length > 0;
  const stem = levels.length > 1 ? "groundwork-plan-" + (levels.indexOf(level) + 1) : "groundwork-concept";
  const filename = stem + (review ? "-review.svg" : ".svg");
  async function exportLayout(){
    setPdfError("");
    setPrinting(true);
    try {
      const {buildConceptPdf}=await import("../lib/sheets");
      const bytes=buildConceptPdf(design,level.id);
      downloadBlob(stem+(review?"-review":"")+"-layout.pdf",new Blob([bytes],{type:"application/pdf"}));
    } catch(e) {
      setPdfError(e instanceof Error ? e.message : "PDF could not be created. Try the SVG instead.");
    } finally { setPrinting(false); }
  }
  return <div className="space-y-3">
    {levels.length > 1 && <label>Plan level
      <select className={selectStyle} value={level.id} onChange={e => setLevelId(e.target.value)}>
        {levels.map(l => <option key={l.id} value={l.id}>{l.name} · {dimension(l.elevation,unit)} {unit}</option>)}
      </select></label>}
    {review && <div role="alert" className="rounded-lg border border-amber-600 p-3">
      <strong>Review only · resolve these warnings before sharing a clean plan.</strong>
      <ul className="list-disc pl-5">{warnings.map(msg => <li key={msg}>{msg}</li>)}</ul>
    </div>}
    {design.cad?.roomIntent?.trialStudyId==="levels" && <p>Stair study · Check the two flights and landing in 3D. The top plan looks down to the stair below. In Docs / exports, place a section through the flight. Slabs represent the concept only. Verify support, guards and headroom separately.</p>}
    <RoomPlan design={design} unit={unit} level={level} svgRef={ref} warnings={warnings}/>
    <details><summary className="cursor-pointer">Read the plan as text</summary>
      <p>{level.name}. Dimensions and offsets are in millimetres from the centre. Positive X is right and positive Z is down.</p>
      <ul>{walls(design,level.id).filter(w=>w.object.visible!==false).map(w=><li key={w.object.id}>
        {w.object.label || "Wall"} · {Math.round(w.w)} × {Math.round(w.d)} at X {Math.round(w.x)}, Z {Math.round(w.z)}, {w.rotationDeg}°
        {w.object.openings?.map(o=><p key={o.id}>{o.kind} · {Math.round(o.widthM*1000)} wide, centre offset {Math.round(o.offsetM*1000)} along wall</p>)}
      </li>)}
      {furniture.map(item=><li key={item.id}>{item.name} at X {item.x}, Z {item.z}, {item.rotationDeg}°</li>)}</ul>
    </details>
    <p>Download only the plan above. Other levels, systems, analysis and version history are excluded. This concept drawing has no construction scale or approval.</p>
    {review && <p>This download includes the warnings above. Correct the drawing to enable a standard export.</p>}
    <p>Layout PDF includes the visible plan{furniture.length ? " and a numbered furniture schedule" : ""}. For CAD sheets without furniture, choose Docs / exports.</p>
    {pdfError && <p role="alert">{pdfError}</p>}
    <div className="flex flex-wrap gap-2">
    <Button onClick={() => {
      if (ref.current) download(filename, new XMLSerializer().serializeToString(ref.current), "image/svg+xml;charset=utf-8");
    }}>{review ? "Download review SVG" : "Download concept SVG"}</Button>
    <Button variant="secondary" loading={printing} onClick={exportLayout}>{review ? "Download review layout PDF" : furniture.length ? "Download furnished PDF" : "Download layout PDF"}</Button>
    </div>
  </div>;
}

export default function RoomTools(props:Props) {
  const Panel = {measure:Measure,furnish:Furnish,share:Share}[props.tool];
  return <Modal open wide title={{measure:"New room",furnish:"Furnish room",share:"Client preview"}[props.tool]} onClose={props.close}>
    <div className="text-sm leading-6"><Panel {...props}/></div>
  </Modal>;
}
