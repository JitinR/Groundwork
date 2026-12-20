import { StudioSignOut } from "../components/StudioSignOut";
import { useEffect, useRef, useState } from "react";
import { RoomCheck } from "../components/RoomCheck";
import { RecoveryControl } from "../components/RecoveryControl";
import { ComparePlans } from "../components/RoomPlan";
import { CadWorkspace } from "../components/CadWorkspace";
import { useToast } from "../components/Toast";
import { Button, Input, Modal } from "../components/ui";
import { compareDrawing, drawingKey, keepVersion, listVersions, openDrawing, recoverySlot, saveDrawing, versionPrefix } from "../lib/localDrawing";
import { cadObjects } from "../lib/cadModel";
import type { Design } from "../types";
import "../components/workspace.css";

import { clearGuestDrawing, privacyRequest, temporaryStore } from "../lib/guestPrivacy";
import { download as downloadRequest } from "../lib/download";

export default function LocalStudio({trial, guide, onTrialEdit, onRestore, describeRestore}: {
  trial?:Design; onTrialEdit?:()=>void; guide?:React.ReactNode;
  onRestore?:(drawing:Design)=>void; describeRestore?:(drawing:Design)=>string;
}) {
  const [temporary]=useState(()=>trial || new URLSearchParams(location.search).get("device")==="shared" ? temporaryStore() : null);
  const browserStore=()=>temporary ?? window.localStorage;
  const [initial] = useState(() => openDrawing(browserStore));
  const [design, setDesign] = useState(trial ?? initial.design);
  const [saved, setSaved] = useState(initial.stored !== null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [open, setOpen] = useState(false);
  const [comparing,setComparing]=useState("");
  const [packaging, setPackaging] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState(initial.problem);
  const [library, setLibrary] = useState<ReturnType<typeof listVersions>>({ versions: [], skipped: 0 });
  const [recovery, setRecovery] = useState<ReturnType<typeof recoverySlot> | null>(null);
  const [recoveryError, setRecoveryError] = useState("");
  const previous = useRef(initial.stored);
  const current = useRef(design);
  const busy = useRef(false);
  const toast = useToast();

  function refresh() {
    try { setLibrary(listVersions(browserStore())); }
    catch { setProblem("Browser storage is unavailable. Export the drawing before leaving."); }
  }
  useEffect(() => {
    function storageChanged(event: StorageEvent) {
      if(temporary) return;
      if (event.key === drawingKey || event.key === null) {
        setChanged(true);
        setSaved(false);
      }
      if (open && (!event.key || event.key.startsWith(versionPrefix))) refresh();
    }
    window.addEventListener("storage", storageChanged);
    return () => window.removeEventListener("storage", storageChanged);
  }, [open]);

  useEffect(() => {
    if (!dirty && !(temporary && saved)) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, temporary, saved]);

  useEffect(() => {
    if (!recovery || !dirty) return;
    let pending = true;
    const flush = () => {
      if (!pending) return;
      pending = false;
      try {
        recovery.write(browserStore(), design);
        if (open) refresh();
      } catch (error) {
        setRecovery(null);
        setRecoveryError(error instanceof Error ? "Recovery stopped. " + error.message : "Storage unavailable. Download a transfer file.");
      }
    };
    const timer = window.setTimeout(flush, 800);
    const hide = () => { if (document.hidden) flush(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", flush);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", flush);
    };
  }, [recovery, design, dirty, open]);

  function edit(next: Design) {
    if (trial && current.current !== next) onTrialEdit?.();
    current.current = next;
    setDesign(next);
    setDirty(true);
    setSaved(false);
  }

  async function save() {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const snapshot = current.current;
      const serialized = await saveDrawing(browserStore(), snapshot, previous.current, navigator.locks);
      if (serialized === null) {
        setChanged(true);
        setSaved(false);
        refresh();
        setOpen(true);
        return;
      }
      previous.current = serialized;
      setProblem("");
      setChanged(false);
      if (current.current === snapshot) {
        setSaved(true);
        setDirty(false);
        if(temporary) toast.push({title:"Temporary copy held in this tab",description:"Download before leaving.",tone:"info"});
        else toast.push({ title: "Saved in this browser", description: "To copy this drawing to your account, choose My projects → New project → Use browser drawing.", tone: "success" });
      }
    } catch {
      setProblem("Save failed. Export your drawing or free browser storage before leaving.");
    } finally { busy.current = false; setSaving(false); }
  }

  function capture(label: string) {
    try {
      keepVersion(browserStore(), current.current, label);
      refresh();
      setName("");
      setProblem("");
      return true;
    } catch {
      setProblem("Could not keep a version. Free some storage or download the drawing first.");
      return false;
    }
  }
  async function compare(item: typeof library.versions[number]) {
    const snapshot = design;
    setPackaging(true);
    try {
      const [{ optionPackage }, { downloadBlob, zipFiles }] = await Promise.all([import("../lib/optionPackage"), import("../lib/download")]);
      const archive = await zipFiles(await optionPackage(item, snapshot));
      downloadBlob("groundwork-options.zip", archive);
    } catch (error) {
      toast.push({ title: "Could not package the comparison", description: error instanceof Error ? error.message : "Check the drawing exports.", tone: "error" });
    } finally { setPackaging(false); }
  }

  async function transfer() {
    const snapshot = current.current;
    setPackaging(true);
    try {
      const [{ transferFile }, { download }] = await Promise.all([import("../lib/drawingTransfer"), import("../lib/download")]);
      download("room.groundwork.json", await transferFile(snapshot), "application/json");
    } catch (error) {
      toast.push({ title: "Transfer unavailable", description: error instanceof Error ? error.message : "Check the drawing.", tone: "error" });
    } finally { setPackaging(false); }
  }

  function restore(next: Design) {
    if (busy.current || changed) return;
    if (dirty && !capture("Before restore")) return;
    edit(next);
    onRestore?.(next);
    setGeneration(n => n + 1);
    setOpen(false);
    toast.push({ title: "Version opened as a draft", description: temporary ? "Download before leaving this tab." : "Save locally to replace the working drawing.", tone: "info" });
  }

  const notice = changed ? "Another tab changed the working drawing. Save your work as a named version, then reload this tab to compare." : "";
  return <main className="local-studio">
    {!open && (notice || problem || recoveryError) && <p role="alert">{notice} {problem} {recoveryError}</p>}
    <CadWorkspace
      temporary={!!temporary}
      checkpoint={()=> !saving && !changed && capture("Before new room")}
      key={generation}
      design={design}
      onChange={edit}
      projectName={temporary ? "Temporary drawing · download before leaving" : "Local drawing"}
      readOnly={false}
      saving={saving}
      saved={saved}
      remoteRevision={null}
      onSave={save}
      projectControls={<>
        {guide}
        <StudioSignOut mode={trial ? "trial" : temporary ? "temporary" : "local"} disabled={saving || packaging} />
        <button className="cad-button" aria-haspopup="dialog" onClick={() => { refresh(); setOpen(true); }}>Versions</button>
        <RoomCheck design={design}/>
        <RecoveryControl design={design} blocked={dirty || saving || changed} restore={restore}
          describeRestore={describeRestore} temporary={!!temporary}/>
        <a className="cad-button" href="/">Home</a>
        {!trial && <a className="cad-button" href="/dashboard">My projects</a>}
      </>}
    />
    <Modal open={open} onClose={() => { if (!packaging) setOpen(false); }} title="Drawing versions">
      <div className="space-y-4 text-sm">
        {temporary ? <p role="alert">Shared device. Drawings and versions exist in memory until you reload or leave. Download before closing.</p> : <>
          <p>Anyone using this browser profile can open these drawings. Clearing site data removes them.</p>
          <a href="?device=shared" className="underline">Start a blank shared-device session</a>
        </>}
        <p>{previous.current ? "One saved drawing" : "No saved drawing"} · {library.versions.length} versions · {library.skipped} unreadable. Downloads and account copies are separate.</p>
        <Button disabled={dirty || changed || saving || !previous.current} onClick={async()=>{
          if(!confirm("Remove the saved guest drawing only? Named versions and downloads remain."))return;
          try{await clearGuestDrawing(browserStore(),previous.current,dirty,navigator.locks);
            previous.current=null;setRecovery(null);setSaved(false);setProblem("Saved copy removed. The current tab still contains the drawing. Close it before handover.");}
          catch(error){setProblem(String(error));}
        }}>Remove saved guest drawing</Button>
        <details><summary>Account deletion request</summary>
          <p>Download a request with a unique reference and send it privately to your service administrator. No request is sent here. Export pending edits before removing account copies at sign-out.</p>
          <Button onClick={()=>downloadRequest("privacy-request.json",JSON.stringify(privacyRequest(),null,2),"application/json")}>Prepare deletion request</Button>
        </details>
        {(notice || problem || recoveryError) && <p role="alert">{notice} {problem} {recoveryError}</p>}
        <label className="flex gap-2 items-start">
          <input type="checkbox" checked={!!recovery} onChange={event => {
            setRecoveryError("");
            setRecovery(event.target.checked ? recoverySlot() : null);
          }} />
          <span><strong>Automatic recovery for this tab</strong><br />After an edit pauses, keep one rolling copy in Versions. {temporary ? "All copies disappear on reload." : "Save locally still updates the main drawing. Enabling a new session starts a separate copy."}</span>
        </label>
        <form className="flex items-end gap-2 flex-wrap" onSubmit={event => {
          event.preventDefault();
          if (capture(name)) toast.push({ title: temporary ? "Temporary version kept until reload" : "Version saved in this browser", tone: "success" });
        }}>
          <Input label="Version name" value={name} placeholder="Option A" maxLength={60} required onChange={e => setName(e.target.value)} />
          <Button type="submit" disabled={!name.trim()}>Keep version</Button>
        </form>
        <details className="rounded-lg border border-slate-700 p-3">
          <summary className="cursor-pointer font-semibold">Continue on another device</summary>
          <p className="py-2">Download the current drawing, including unsaved edits. This unencrypted file excludes other versions. Keep it private.</p>
          <Button size="sm" disabled={packaging} onClick={() => void transfer()}>Download transfer file</Button>
          <p className="pt-2">On the other device, sign in to Groundwork and choose My projects → New project → Import transfer file. First time here? Create an account and verify your email first.</p>
        </details>
        <p>Compare a version (A) with the working drawing (B). Each ZIP contains both PDFs, DXFs and IFCs, object changes, quantities and checksums. Opening a version keeps unsaved edits in a separate copy.</p>
        {library.skipped > 0 && <p role="alert">{library.skipped} unreadable copies left untouched.</p>}
        {open && library.versions.map(item => {
          const diff = compareDrawing(item.design, design);
          return <div className="space-y-2 border-t pt-3" key={item.key}>
            <strong className="break-words">{item.name}</strong>
            {describeRestore && <p>{describeRestore(item.design)}</p>}
            <p>{new Date(item.createdAt).toLocaleString()} · {cadObjects(item.design).length} objects</p>
            <p>Since this version · {diff.added} added · {diff.changed} edited · {diff.removed} removed</p>
            <button className="underline py-2" aria-expanded={comparing===item.key} onClick={()=>setComparing(comparing===item.key?"":item.key)}>Compare plans</button>
            {comparing===item.key && <ComparePlans a={item.design} b={design}/>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={packaging} onClick={() => void compare(item)}>Compare ZIP</Button>
              <Button size="sm" disabled={saving || changed || packaging} onClick={() => restore(item.design)}>Open as draft</Button>
              <Button size="sm" variant="ghost" disabled={packaging} onClick={() => {
                if (!window.confirm("Remove this saved version from this browser? This cannot be undone.")) return;
                try { browserStore().removeItem(item.key); if (item.key === recovery?.key) setRecovery(null); refresh(); }
                catch { setProblem("Could not remove the version."); }
              }}>Remove version</Button>
            </div>
          </div>;
        })}
      </div>
    </Modal>
  </main>;
}
