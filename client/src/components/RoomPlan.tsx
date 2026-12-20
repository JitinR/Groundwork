import { layoutChanges } from "../lib/localDrawing";
import type { Ref } from "react";
import type { BuildingLevel, Design } from "../types";
import { dimension, type Unit } from "../lib/cadDimensions";
import { clearZones, studyStair, furnitureBox, walls, type Footprint } from "../lib/roomAssessment";

export function planExtent(design: Design, level?: BuildingLevel) {
  let x = design.room.widthMm/2, z = design.room.depthMm/2;
  for (const b of [...walls(design,level?.id), ...(level?.elevation ? [] : design.furniture.map(furnitureBox))]) {
    const angle = b.rotationDeg*Math.PI/180, c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
    x = Math.max(x, Math.abs(b.x)+(c*b.w+s*b.d)/2);
    z = Math.max(z, Math.abs(b.z)+(s*b.w+c*b.d)/2);
  }
  return Math.max(x/300,z/175,1);
}

// Keep the warning text in the drawing, including in viewers that ignore metadata.
function warningLines(message: string) {
  const lines: string[] = [];
  let rest = message.replace(/\s+/g, " ").trim();
  while (rest.length > 68) {
    const space = rest.lastIndexOf(" ", 68);
    const end = space > 0 ? space : 68;
    lines.push(rest.slice(0,end));
    rest = rest.slice(end).trimStart();
  }
  if (rest) lines.push(rest);
  return lines;
}

type Props = { warnings?:string[]; level?:BuildingLevel; design:Design; unit:Unit; extent?:number; svgRef?:Ref<SVGSVGElement>;
  onPlace?:(x:number,z:number)=>void; onSelect?:(id:string)=>void; selected?:string };
export function RoomPlan({ design, unit, level, extent = planExtent(design,level), svgRef, onPlace, onSelect, selected, warnings = [] }:Props) {
  const {widthMm,depthMm} = design.room;
  const size = (v:number) => dimension(v/1000,unit);
  const transform = (b:Footprint) => "translate("+b.x+" "+b.z+") rotate("+(-b.rotationDeg)+")";
  const list = walls(design, level?.id).filter(w=>w.object.visible!==false);
  const items = level?.elevation ? [] : design.furniture.map(furnitureBox);
  const stair=studyStair(design,level?.id);
  const shop=design.cad?.roomIntent?.trialStudyId==="shop" ? clearZones(design) : [];
  const heading = level && (level.name !== "Ground" || level.elevation !== 0) ? level.name : "Ground floor";
  const legend = items.map((item,i)=> (i+1)+". "+item.name+" · "+size(item.w)+" × "+size(item.d)+" "+unit+" · "+item.rotationDeg+"° · "+(item.finish ?? "satin"));
  const notes = warnings.flatMap(warningLines);
  const noteTop = 468 + legend.length * 22;
  const height = noteTop + (notes.length ? 54 + notes.length * 20 : 0);
  return <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={"0 0 640 "+height}
    width="640" height={height} role="img" aria-label={heading+" concept plan"}
    style={{width:"100%",height:"auto",display:"block",cursor:onPlace?"crosshair":"default"}} fontFamily="sans-serif"
    onClick={onPlace ? e=>{
      if (e.target instanceof Element && e.target.closest("[data-wall]")) return;
      const matrix = e.currentTarget.getScreenCTM();
      if (!matrix) return;
      const p = new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
      if (p.y >= 42 && p.y <= 398) onPlace(Math.round((p.x-320)*extent), Math.round((p.y-220)*extent));
    }:undefined}>
    <rect width="100%" height="100%" fill="#faf8f2"/>
    <text x="20" y="27" fontSize="15" fill="#253631" fontWeight="bold">GROUNDWORK  /  {heading.slice(0,20)} concept</text>
    <text x="620" y="27" textAnchor="end" fontSize="14" fill="#33443c">Original outside · {size(widthMm)} × {size(depthMm)} {unit}</text>
    <g transform={"translate(320 220) scale("+(1/extent)+")"}>
      <rect x={-widthMm/2} y={-depthMm/2} width={widthMm} height={depthMm} fill="#eeeadd"/>
      {stair.map((part,i)=><g key={i} transform={transform(part)}>
        <rect x={-part.w/2} y={-part.d/2} width={part.w} height={part.d} fill={part.landing?"#c7dcd4":"#f9f8f0"} stroke="#496b63" strokeWidth={extent}/>
        {part.landing && <text textAnchor="middle" fill="#18382c" fontSize={extent*12}>Stair landing</text>}
      </g>)}
      {shop.map(zone=><text key={zone.name} x={(zone.x0+zone.x1)/2} y={zone.z0+extent*17} textAnchor="middle" fill="#264c40" fontSize={extent*13}>{zone.name}</text>)}
      {list.map(w=><g key={w.object.id} data-wall={onPlace ? "" : undefined} transform={transform(w)}>
        <title>{w.object.label || "Wall"} · {size(w.w)} × {size(w.d)} {unit}</title>
        <rect x={-w.w/2} y={-w.d/2} width={w.w} height={w.d} fill="#30413e"/>
        {w.object.openings?.map(o=><g key={o.id} transform={"translate("+o.offsetM*1000+" 0)"}>
          <title>{o.kind} · {size(o.widthM*1000)} {unit}</title>
          <rect x={-o.widthM*500} y={-w.d/2} width={o.widthM*1000} height={w.d} fill={o.kind==="window"?"#68bccc":o.kind==="door"?"#dc9648":"white"}/>
        </g>)}
      </g>)}
      {items.map((f,i)=><g key={f.id} transform={transform(f)}
        style={onSelect ? {cursor:"pointer"} : undefined}
        onClick={onPlace ? e=>{ e.stopPropagation(); onSelect?.(f.id); } : undefined}>
        <rect x={-f.w/2} y={-f.d/2} width={f.w} height={f.d} rx={Math.min(f.w,f.d)/10}
          fill={/^#[0-9a-f]{6}$/i.test(f.color)?f.color:"#85918a"} stroke={f.id===selected?"#ed6422":"#33443c"} strokeWidth={extent*(f.id===selected?3:1)}/>
        <path d={"M"+(-f.w*.35)+" "+(-f.d*.34)+"h"+(f.w*.7)} stroke="white" strokeWidth={extent*2}/>
        <text transform={"rotate("+f.rotationDeg+")"} textAnchor="middle" y={extent*5} fontSize={extent*14} fill="white" stroke="#253631" strokeWidth={extent*3} paintOrder="stroke">{i+1}</text>
      </g>)}
    </g>
    <text x="20" y="424" fontSize="14" fill="#33443c">Orange · door     Blue · window     White · void     Numbers · furniture footprints</text>
    <text x="20" y="447" fontSize="13" fill="#58605a">Floor elevation · {level ? dimension(level.elevation,unit)+" "+unit : "Ground"} · Original footprint shaded · For discussion only · Unscaled</text>
    {legend.map((line,i)=><text key={i} x="20" y={471+22*i} fontSize="15" fill="#253631">{line}</text>)}
    {notes.length > 0 && <g transform={"translate(0 "+noteTop+")"}>
      <rect width="640" height={height-noteTop} fill="#fff1d6"/>
      <text x="20" y="24" fill="#852a12" fontSize="15" fontWeight="bold">REVIEW ONLY · Resolve before sharing · Not for construction</text>
      {notes.map((line,i) => <text key={i} x="20" y={46+20*i} fontFamily="monospace" fontSize="13" fill="#612913">{line}</text>)}
    </g>}
  </svg>;
}

export function ComparePlans({a,b}:{a:Design;b:Design}) {
  const extent = Math.max(planExtent(a),planExtent(b));
  return <div className="space-y-2">
    <p>Same scale and centre. Only visible ground walls, openings and furniture are shown.</p>
    <ul>{layoutChanges(a,b).map((line,i)=><li key={i}>{line}</li>)}</ul>
    <strong>A · Saved version</strong><RoomPlan design={a} unit="mm" extent={extent}/>
    <strong>B · Working drawing</strong><RoomPlan design={b} unit="mm" extent={extent}/>
  </div>;
}
