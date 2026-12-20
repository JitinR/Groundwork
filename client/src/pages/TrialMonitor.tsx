import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../api";
import { StudioSignOut } from "../components/StudioSignOut";
import "./trial.css";
import "./trialMonitor.css";

type Run = {
  group:string; start:number; expires:number; target:number; joined:number; signedIn:number;
  fresh:number; visible:number; edited:number; activeEditors:number; working:number; sustained:number; departed:number;
  errors:number; throttles:number; mailFailures:number;
};
type Snapshot = { time:number; run:Run|null };
const time = (seconds:number) => new Date(seconds*1000).toLocaleTimeString();
const duration = (seconds:number) => Math.floor(seconds/60)+"m "+String(seconds%60).padStart(2,"0")+"s";

export default function TrialMonitor() {
  const [snapshot,show] = useState<Snapshot>();
  const [issue,warn] = useState("");
  const [busy,lock] = useState(false);
  const [confirm,ask] = useState(false);
  const [copyLabel,setCopy] = useState("Copy group link");
  const [peak,record] = useState(0);
  const [longest,keep] = useState(0);
  const observed = useRef("");
  const inFlight = useRef<AbortController|null>(null);
  const run = snapshot?.run;
  const link = run ? window.location.origin+"/trial#group="+run.group : "";
  async function refresh() {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const next = await request<Snapshot>("/api/trial-monitor/summary",{cache:"no-store",signal:controller.signal});
      if (controller.signal.aborted) return;
      const group = next.run?.group ?? "";
      if (group !== observed.current) {
        record(0); keep(0); ask(false); setCopy("Copy group link");
        observed.current = group;
      }
      record(value=>Math.max(value,next.run?.working ?? 0));
      keep(value=>Math.max(value,next.run?.sustained ?? 0));
      show(next); warn("");
    } catch(error) {
      if (controller.signal.aborted) return;
      show(undefined);
      warn(error instanceof ApiError && error.status===403 ? "This page is reserved for the facilitator. Sign in with the verified host account." :
        error instanceof ApiError && error.status===401 ? "Your session ended. Sign in again." :
        "Live counts unavailable. Check your connection and retry before admitting more participants.");
    }
  }
  useEffect(()=>{
    if (busy) return;
    function update() { if (!document.hidden) void refresh(); else show(undefined); }
    update();
    const timer = window.setInterval(update,15000);
    document.addEventListener("visibilitychange",update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",update);
      inFlight.current?.abort();
    };
  },[busy]);

  async function change(action:"start"|"end") {
    if (busy) return;
    lock(true); ask(false);
    try {
      await request("/api/trial-monitor/"+action,{method:"POST",body:JSON.stringify(run ? {group:run.group} : {})});
    } catch { window.alert("The session change could not be confirmed. Check the refreshed monitor."); }
    finally { lock(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link); setCopy("Link copied"); }
    catch { setCopy("Select and copy the link"); }
  }
  function download() {
    if (!run || !snapshot) return;
    const { group, ...counts } = run;
    void group;
    const blob = new Blob([JSON.stringify({observedAt:new Date(snapshot.time*1000).toISOString(),
      ...counts,peakInThisTab:peak,longestSecondsInThisTab:longest,visibleWindowSeconds:90,editWindowSeconds:120,
      scope:"activeEditors includes earlier sign-ins. working counts only active editors with new sign-ins. Errors cover the whole trial service. Confirm task outcomes with participants."},null,2)],
      {type:"application/json"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download="groundwork-counts-"+snapshot.time+".json"; a.click();
    window.setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  const counts = run ? [
    ["Joined",run.joined,"Distinct group accounts"],
    ["Signed in",run.signedIn,"Currently valid sessions"],
    ["New sign-ins",run.fresh,"Signed in after the start"],
    ["Editor visible",run.visible,"Seen in the last 90 seconds"],
    ["Active editors",run.activeEditors,"Recently visible and editing, including earlier sign-ins"],
    ["Made a change",run.edited,"At least once in this group"],
    ["Left",run.departed,"No valid joined session"],
  ] as const : [];
  return <main className="trial-page tm">
    <header><a href="/">groundwork</a><span>Facilitator</span><StudioSignOut mode="picker"/></header>
    <div className="tm-body">
      <div className="tm-row"><h1>Trial monitor</h1>
        {snapshot && <small role="status">Updated {time(snapshot.time)} · Every 15s</small>}
      </div>
      {issue && <section className="tm-light"><p role="alert">{issue}</p>
        <button onClick={()=>void refresh()}>Retry</button> <a href="/trial">Open practice</a></section>}
      {!snapshot && !issue && <p role="status">Checking facilitator access…</p>}
      {snapshot && !run && <section className="tm-start">
        <div><small>Supervised practice</small><h2>Bring 40 people into one session.</h2>
          <p>Start just before the appointment. Share the new group link privately. Each participant should sign in with their own Groundwork account in a fresh browser profile and choose Join monitored session.</p>
          <button disabled={busy} onClick={()=>void change("start")}>Start session</button>
        </div>
        <div><h3>What counts</h3><p>Each participant needs a new sign-in, a visible editor and a recent drawing change. A second tab cannot increase the count.</p>
          <p>Keep this monitor open to track peak activity. Sessions last up to two hours. The dashboard shows totals only.</p></div>
      </section>}
      {snapshot && run && <>
        <div className="tm-link">
          <div><label htmlFor="tm-url">Participant link · Ends at {time(run.expires)}</label>
            <textarea rows={2} id="tm-url" readOnly value={link} onFocus={e=>e.target.select()}/></div>
          <button onClick={()=>void copy()}>{copyLabel}</button>
        </div>
        <section className="tm-summary">
          <div className="tm-primary"><h2>Active with new sign-in</h2><strong>{run.working}<span> / {run.target}</span></strong>
            <progress max={run.target} value={Math.min(run.target,run.working)} aria-label="Active editors signed in after start"/>
            <p>Of {run.activeEditors} active editors, {run.working} signed in after this group started. Active means visible within 90 seconds with a change in the last 2 minutes.</p>
          </div>
          <div className="tm-counts">{counts.map(([label,value,detail])=><div key={label}>
            <h3>{label}</h3><strong>{value}</strong><p>{detail}</p>
          </div>)}</div>
        </section>
        <section className="tm-light">
          <div className="tm-row"><h2>40 active with new sign-ins</h2><b>{duration(run.sustained)} / 30m</b></div>
          <progress max={1800} value={Math.min(1800,run.sustained)} aria-label="Continuous overlap in seconds"/>
          <p>This tab recorded a peak of {peak} active with new sign-ins and a longest overlap of {duration(longest)}. A gap in activity resets the affected participant’s timer.</p>
          <p>{run.sustained>=1800 ? "Activity target reached. Confirm task completion and any problems with the group." :
            run.fresh < run.signedIn ? "Some sessions predate this group. They count as active when editing. To qualify for the target, download any work before signing out and rejoining." :
            "Verify that each person can edit, undo and redo. A count alone cannot confirm correct results."}</p>
        </section>
        <section className="tm-light">
          <h2>Trial service since {time(run.start)}</h2>
          <p className={run.errors+run.throttles+run.mailFailures ? "tm-alert" : ""}>
            {run.mailFailures} code delivery failures · {run.throttles} rate limits · {run.errors} server errors
          </p>
          <p>These totals include traffic outside the group. A mail provider accepting a code cannot confirm inbox delivery. Pause admissions if anyone is blocked.</p>
        </section>
        <div className="tm-row">
          <button onClick={download}>Download counts</button>
          {confirm ? <><p>End monitoring and clear group records? Drawings and logins are unchanged.</p>
            <button onClick={()=>ask(false)}>Cancel</button>
            <button disabled={busy} onClick={()=>void change("end")}>End and clear</button></> :
            <button className="tm-secondary" onClick={()=>ask(true)}>End session</button>}
        </div>
      </>}
    </div>
  </main>;
}
