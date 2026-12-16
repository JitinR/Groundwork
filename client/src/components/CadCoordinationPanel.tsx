import { recordAction, type ReviewAction } from "../lib/coordinationReview";
import { coordinationGroups } from "../lib/coordinationGroups";
import { useMemo, useEffect, useRef, useState } from "react";
import type { CadAnalysisRecord, Design } from "../types";
import { cadCoordinationScene } from "../lib/cadCoordination";
import { cadGeometryFingerprint } from "../lib/cadModel";
import { cadObjects } from "../lib/cadModel";
import { cadMep } from "../lib/cadNetworks";
import type { GeometryResponse } from "../lib/geometry.worker";
import type { MeshClashReport } from "../lib/meshClash";

const descriptions = {
  "surface-intersection": "Surface intersection",
  "solid-containment": "Solid containment",
  "coplanar-contact": "Coplanar contact",
};

function Findings({ report, labels, onFocus, review }: {
  review: (key:string,kind:string)=>React.ReactNode;
  report: MeshClashReport;
  labels: Map<string, string>;
  onFocus: (ids: string[]) => void;
}) {
  const [hideContacts, setHideContacts] = useState(false);
  const [limit, setLimit] = useState(20);
  const groups = useMemo(() => coordinationGroups(report.clashes), [report.clashes]);
  const visible = hideContacts ? groups.filter(group => group.kind !== "coplanar-contact") : groups;
  if (!groups.length) return <p className="cad-muted">No findings within the checked scope.</p>;
  return <>
    <p className="cad-muted" role="status">{visible.length} of {groups.length} groups · {report.clashes.length} mesh findings in total</p>
    <label className="cad-contact-filter"><input type="checkbox" checked={hideContacts} onChange={e => {
      setHideContacts(e.target.checked); setLimit(20);
    }} />Hide coplanar contacts</label>
    <p className="cad-muted">Grouped by object pair and type. Check intended joints before changing geometry. Points are approximate model coordinates in metres.</p>
    {!visible.length && <p className="cad-muted">Only contacts were reported. Clear the filter to inspect them.</p>}
    {visible.slice(0, limit).map(({ key, ids, kind, findings }) =>
      <article className="cad-finding" key={key}>
        <button className="cad-issue cad-linked-issue" onClick={() => onFocus(ids)}>
          <strong>{descriptions[kind]}</strong><br />
          {ids.map(id => labels.get(id) ?? id.slice(0,8)).join(" / ")}
          <small>Highlight pair →</small>
        </button>
        {review(key,kind)}
        <details>
          <summary>{findings.length} mesh {findings.length === 1 ? "result" : "results"}</summary>
          <ol>{findings.map((item, index) => <li key={index}>
            {item.point.map((n, axis) => "XYZ"[axis] + " " + n.toFixed(4)).join(" · ")}
            <small>{item.meshA} / {item.meshB}</small>
          </li>)}</ol>
        </details>
      </article>)}
    {visible.length > limit && <button className="cad-button" onClick={() => setLimit(n => n + 20)}>Show more pairs ({visible.length - limit} remaining)</button>}
  </>;
}

interface Props { onReview: (next:Design)=>void; design: Design; readOnly: boolean; onRecord: (record: CadAnalysisRecord) => void; onFocus: (ids: string[]) => void; }
export function CadCoordinationPanel({ design, readOnly, onRecord, onFocus, onReview }: Props) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const worker = useRef<Worker | null>(null), timeout = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(design); latest.current = design;
  useEffect(() => () => { worker.current?.terminate(); if (timeout.current) clearTimeout(timeout.current); }, []);
  const record = design.cad?.analyses?.find(item => item.id === "cad-mesh-coordination");
  const report = record?.result as unknown as MeshClashReport | undefined;
  const labels = new Map([...cadObjects(design).map(item => [item.id, item.label ?? item.kind] as const), ...cadMep(design).elements.map(item => [item.id, item.name] as const)]);
  const stop = () => { worker.current?.terminate(); worker.current = null; if (timeout.current) clearTimeout(timeout.current); setBusy(false); };
  const run = () => {
    stop(); setError("");
    try {
      const scene = cadCoordinationScene(design), fingerprint = cadGeometryFingerprint(design), revision = design.cad?.revision ?? 0;
      if (!scene.meshes.length) throw new Error("Create architectural solids or MEP routes before running this check.");
      const sourceObjectIds = [...new Set(scene.meshes.map(mesh => mesh.sourceId))];
      const instance = new Worker(new URL("../lib/geometry.worker.ts", import.meta.url), { type: "module" }); worker.current = instance; setBusy(true);
      instance.onmessage = (event: MessageEvent<GeometryResponse>) => {
        const response = event.data;
        if (response.kind === "error") { setError(response.message); stop(); return; }
        if (response.kind !== "clashes") return;
        stop();
        if (cadGeometryFingerprint(latest.current) !== fingerprint || (latest.current.cad?.revision ?? 0) !== revision) { setError("Model changed while checking. The outdated result was discarded; run the check again."); return; }
        onRecord({ id: "cad-mesh-coordination", sourceObjectIds, sourceRevision: revision, status: "current", method: "Groundwork triangle SAT / closed-mesh containment in geometry worker", units: "m", inputs: { sourceObjectIds, toleranceM: 1e-6, scope: "Authored CAD solids and nominal MEP meshes, all visibility states" }, assumptions: scene.warnings, designBasis: "Physical mesh coordination at 1 micrometre numerical tolerance; service clearance envelopes are a separate approximate screen", result: response.report as unknown as Record<string, unknown> });
      };
      instance.onerror = () => { setError("The coordination worker failed. The project was not changed."); stop(); };
      timeout.current = setTimeout(() => { setError("Coordination exceeded the 30-second limit. Review a smaller subset."); stop(); }, 30000);
      instance.postMessage({ id: 1, operation: "clash", scene, tolerance: 1e-6 });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Coordination could not start"); stop(); }
  };
  return <section className="cad-group"><div className="cad-section-title"><h3>Physical mesh check</h3><span className={`cad-validity ${record?.status ?? "incomplete"}`}>{record?.status === "needs-recalculation" ? "Needs recalculation" : record?.status ?? "Not run"}</span></div><p className="cad-muted">Uses the existing mesh solver with the same authored geometry as the viewport and GLB. Hidden elements remain in the check. Context geometry and clearance volumes are excluded.</p><button className="cad-button cad-primary" disabled={readOnly || busy} onClick={run}>{busy ? "Checking mesh geometry…" : "Check physical intersections"}</button>{busy && <button className="cad-button" onClick={stop}>Cancel check</button>}
    {error && <p className="cad-issue" role="alert">{error}</p>}
    {report && <><p className="cad-muted">Model r{record?.sourceRevision} · {report.complete ? "Complete within scope" : "Partial report — review limits"} · {report.triangleTests} triangle tests</p>{report.warnings.map((warning, index) => <p key={index} className="cad-muted">{warning}</p>)}<Findings review={(key,kind)=><details>
        <summary>Dispositions · {design.cad?.reviewActions?.filter(a=>a.pair===key).length??0}</summary>
        <form className="grid gap-2" onSubmit={event=>{
          event.preventDefault();const data=new FormData(event.currentTarget);
          try{
            onReview(recordAction(design,{pair:key,revision:record!.sourceRevision,
              owner:String(data.get("owner")),discipline:String(data.get("discipline")),basis:String(data.get("basis")),
              evidence:String(data.get("evidence")),status:data.get("status") as ReviewAction["status"]}));
            setError("");
          }catch(e){setError(String(e));}
        }}>
          <fieldset disabled={readOnly||busy||record?.status!=="current"||record.sourceRevision!==design.cad?.revision}>
          {["owner","discipline","basis","evidence"].map(item=><label className="cad-field" key={item}>{item}<input name={item} maxLength={300} required={item!=="evidence"}/></label>)}
          <select aria-label="Disposition" name="status"><option>assigned</option><option>resolution proposed</option>{kind==="coplanar-contact"&&<option>contact reviewed</option>}</select>
          <button className="cad-button" type="submit">Record disposition</button></fieldset>
        </form></details>} report={report} labels={labels} onFocus={onFocus} /></>}
    {!!design.cad?.reviewActions?.length && <details><summary>Coordination history ({design.cad.reviewActions.length})</summary>
      <p>Independent discipline approval remains required.</p>
      {design.cad.reviewActions.slice().reverse().map((item,i)=><article className="cad-finding" key={i}>
        <strong>r{item.revision} · {item.revision===design.cad?.revision?item.status:"Recheck after revision"}</strong>
        <p>{item.discipline} · {item.owner} · {item.at}</p><p>{item.pair}</p><p>{item.basis}</p><p>{item.evidence}</p>
      </article>)}</details>}
  </section>;
}
