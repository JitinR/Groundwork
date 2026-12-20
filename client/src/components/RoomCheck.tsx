import {useState} from "react";
import type {Design} from "../types";
import {assessRoom,clearZones,makeRoom} from "../lib/roomAssessment";
import {Button,Modal} from "./ui";

export function RoomCheck({design,replace}:{design:Design;replace?:(d:Design)=>void}){
  const [open,setOpen]=useState(false),[error,setError]=useState("");
  const intent=design.cad?.roomIntent,report=open?assessRoom(design):null;
  const zones=report ? clearZones(design,report) : [];
  if(design.community||design.infra)return null;
  return <><button className="cad-button" onClick={()=>setOpen(true)}>Room check</button>
    <Modal open={open} onClose={()=>setOpen(false)} title="Room dimensions and circulation">
      <div className="space-y-3 text-sm">
        {intent && <p>Original {intent.basis} · {intent.widthMm} × {intent.depthMm} mm, walls {intent.thicknessMm} mm</p>}
        {report?.supported ? <><p>Current clear perimeter · {Math.round(report.clearWidth)} × {Math.round(report.clearDepth)} mm before partitions</p>
          {zones.length ? <section>
            <h3 className="font-semibold">Clear floor areas</h3>
            <ol>{zones.map(zone=><li key={zone.name}>
              {zone.name} · {Math.round(zone.width)} × {Math.round(zone.depth)} mm · <strong>{zone.area.toFixed(2)} m²</strong>
            </li>)}</ol>
            <p>Between inside wall faces. Partition footprints and thresholds are excluded. Bedroom labels follow bed positions. Verify dimensions before estimating.</p>
          </section> : <p>Room areas need complete, visible rectangular partitions. Measure this layout manually.</p>}
          <p>Concept check using 600 mm square samples every 100 mm and a conservative door swing envelope. Confirm actual use zones, access and code with the architect.</p>
          <ul>{report.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul>{!report.issues.length && <p>No sampled obstruction found.</p>}</>:<p>{report?.reason}</p>}
        {replace && <form className="grid gap-3" onSubmit={e=>{
          e.preventDefault();const f=new FormData(e.currentTarget);
          try{const next=makeRoom({width:Number(f.get("width")),depth:Number(f.get("depth")),height:Number(f.get("height")),thickness:Number(f.get("thickness")),inside:f.get("basis")==="clear"},.5,true);
            if(confirm("Replace this tab’s working drawing with a new room? Save separately to retain it.")){replace(next);setError("");setOpen(false);}
          }catch(err){setError(String(err));}
        }}>
          <label>New room basis <select name="basis" className="bg-slate-800 text-white"><option value="clear">Clear inside</option><option value="outside">Outside faces</option></select></label>
          {Object.entries({width:6000,depth:4000,height:2700,thickness:120}).map(([name,value])=><label key={name}>Room {name} (mm) <input className="bg-slate-800 text-white" type="number" name={name} required defaultValue={value}/></label>)}
          <Button type="submit">Start measured room</Button><p role="alert">{error}</p>
        </form>}
      </div>
    </Modal></>;
}
