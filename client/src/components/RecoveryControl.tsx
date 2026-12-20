import { useRef, useState } from "react";
import type { Design } from "../types";
import { capacity,readRecovery,recoveryFile,saveLimit } from "../lib/projectCapacity";
import { transferLimit } from "../lib/designLimits";
import { download } from "../lib/download";
import { Modal,Button } from "./ui";

export function RecoveryControl({design,patch,draft,restore,blocked,describeRestore,temporary}:{
  design:Design;patch?:object;draft?:object;restore?:(d:Design)=>void;blocked?:boolean;
  describeRestore?:(drawing:Design)=>string;temporary?:boolean;
}) {
  const selection = useRef(0);
  const [open,setOpen]=useState(false);
  const [message,setMessage]=useState("");
  const [copy,setCopy]=useState<Design|null>(null);
  const info=open ? capacity(design,patch,draft) : null;
  return <>
    <button className="cad-button" aria-haspopup="dialog" onClick={()=>{selection.current++;setOpen(true);setMessage("");setCopy(null);}}>Storage</button>
    <Modal title="Storage and recovery" open={open} onClose={()=>setOpen(false)}>
      {info && <div className="space-y-3 text-sm">
        <p>{patch?"Project request":"Estimated request before account metadata"} · {info.request.toLocaleString()} / {saveLimit.toLocaleString()} bytes</p>
        {info.draftChars!==null && <p>Draft including merge base · {info.draftChars.toLocaleString()} / 4,000,000 characters before tab metadata</p>}
        {design.cad?.authoredRoomShell && !design.community && !design.infra && <p>Room transfer · {info.transfer.toLocaleString()} / {transferLimit.toLocaleString()} bytes</p>}
        {info.problem && <p role="alert">{info.problem} Download a recovery copy before leaving.</p>}
        <p>Recovery files contain the current design only. They are readable by anyone with the file. Store attachments, history and issued files separately.</p>
        {temporary && <p>Keep in tab is temporary. To open this drawing after a reload or sign-out, download the recovery file now and check that it was saved.</p>}
        <Button onClick={async()=>{try{download("design.groundwork-recovery.json",await recoveryFile(design),"application/json");}
          catch(e){setMessage(String(e));}}}>Download recovery file</Button>
        {restore ? <><label className="block">Open recovery file <input type="file" accept=".json" disabled={blocked} onChange={async e=>{
          const file = e.target.files?.[0], request = ++selection.current;
          setCopy(null);
          setMessage("");
          if (!file) return;
          try {
            const verified = await readRecovery(file);
            if (request === selection.current) setCopy(verified);
          } catch (error) {
            if (request === selection.current) setMessage(String(error));
          }
        }}/></label>
        {blocked && <p>{temporary ? "Close Storage and choose Keep in tab before opening a recovery file." : "Save current edits before opening a recovery file."}</p>}
        {copy && describeRestore && <p role="status">{describeRestore(copy)}</p>}
        {copy && <Button disabled={blocked} onClick={()=>{restore(copy);setOpen(false);}}>Open verified copy in this tab</Button>}</> :
        <p>Use Storage in the guest editor to open a copy without changing this project.</p>}
        <p role="status">{message}</p>
      </div>}
    </Modal>
  </>;
}
