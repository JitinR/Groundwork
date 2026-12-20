import { useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { useTrialPresence } from "../lib/trialPresence";
import { StudioSignOut } from "../components/StudioSignOut";
import {useEffect,useState} from "react";
import {briefs,study,help,tasks,outcomes,trialReport,recoveredBrief,type Brief,type GuideBrief,type Outcome} from "../lib/trial";
import {download} from "../lib/download";
import {Modal,Button} from "../components/ui";
import LocalStudio from "./LocalStudio";
import "./trial.css";

type Session={brief:GuideBrief;design:ReturnType<typeof study>;start:number;record:boolean;switched?:boolean};

function Guide({session,open,setOpen}:{session:Session;open:boolean;setOpen:(value:boolean)=>void}) {
  const [query,search]=useState("");
  const [results,setResults]=useState<Outcome[]>(tasks.map(()=>outcomes[0]));
  const [errors,setErrors]=useState(0);
  const [record,consent]=useState(session.record);
  const [note,setNote]=useState("");
  const [rating,rate]=useState("");
  const [reuse,again]=useState("Undecided");
  const [saved,mark]=useState(false);
  const [discarded,setDiscarded]=useState(false);
  function discard() {
    setNote("");
    setErrors(0);
    setResults(tasks.map(()=>outcomes[0]));
    rate("");
    again("Undecided");
    consent(false);
    setDiscarded(true);
  }
  const matches=help.filter(pair=>pair.join(" ").toLowerCase().includes(query.toLowerCase().trim()));
  useEffect(()=>{
    if(!record)return;
    const count=()=>setErrors(n=>n+1);
    window.addEventListener("error",count);
    window.addEventListener("unhandledrejection",count);
    return ()=>{window.removeEventListener("error",count);window.removeEventListener("unhandledrejection",count)};
  },[record]);
  return <>
    <Modal open={open} title={session.brief.title} onClose={()=>setOpen(false)} wide>
      <div className="trial-guide">
        <p>{session.brief.goal}</p>
        <ol><li>Choose a wall in Model explorer and check Length in the inspector.</li>
          <li>Change a dimension or use Furnish. Undo, then redo the change.</li>
          <li>Review the plan and open Storage. Download a recovery file, keep a version and try restoring.</li></ol>
        <p>Reopen Trial guide for help or feedback. Download anything you need before leaving. Choose Sign out in the toolbar when finished. Reloading or signing out clears this study.</p>
        <Button onClick={()=>setOpen(false)}>Continue drawing</Button>
        <label>Search help<input type="search" value={query} placeholder="Try furniture or recovery" onChange={e=>search(e.target.value)}/></label>
        {matches.map(([title,body])=><details key={title}><summary>{title}</summary><p>{body}</p></details>)}
        {!matches.length && <p role="status">No topic found. Try “wall” or “save”.</p>}
        <p>Need help or want to stop? Tell your facilitator during the appointment. Stop immediately if you see unfamiliar data, a payment request or lost work.</p>
        {discarded && <p role="status">Recording stopped. Feedback cleared from this tab. Delete any downloaded copies separately.</p>}
        {session.switched && !record && !discarded && <div>
          <p>Feedback is off for this study. You can keep a new record in this tab only.</p>
          <Button onClick={() => consent(true)}>Start private feedback</Button>
        </div>}
        {record && <form autoComplete="off" onChange={()=>mark(false)} onSubmit={e=>{
          e.preventDefault();
          const report=trialReport(session.brief,results,performance.now()-session.start,errors,+rating,reuse,note);
          download("groundwork-feedback.json",JSON.stringify(report,null,2),"application/json");
          mark(true);
        }}>
          <h4>Private feedback</h4>
          <p>Only you keep this record. Your facilitator will not collect files or personal notes.</p>
          <Button type="button" variant="ghost" onClick={discard}>Discard feedback and stop recording</Button>
          {tasks.map((task,i)=><label key={task}>{task}<select value={results[i]} onChange={e=>setResults(results.map((v,k)=>i===k?e.target.value as Outcome:v))}>
            {outcomes.map(o=><option key={o}>{o}</option>)}</select></label>)}
          <label>Satisfaction (1 low to 10 high)<input required type="number" min={1} max={10} value={rating} onChange={e=>rate(e.target.value)}/></label>
          <label>Would you use this again?<select value={reuse} onChange={e=>again(e.target.value)}><option>Undecided</option><option>Yes</option><option>No</option></select></label>
          <label>What happened? Omit names, client data and credentials.<textarea autoComplete="off" spellCheck={false} value={note} maxLength={800} onChange={e=>setNote(e.target.value)}/></label>
          <p>Browser errors counted while drawing · {errors}. Feedback downloads to your device. Nothing is submitted.</p>
          <Button type="submit">Download feedback</Button>
          {saved && <p role="status">Download requested. Keep this file private on your own device.</p>}
        </form>}
        <a href="/trial">Leave and choose another study</a>
      </div>
    </Modal>
  </>;
}

export default function Trial(){
  const [brief,select]=useState<Brief>(briefs[0]);
  const [record,consent]=useState(false);
  const [session,start]=useState<Session>();
  const [open,setOpen]=useState(true);
  const { user } = useAuth();
  const group = /^#group=([0-9a-f]{32})$/.exec(useLocation().hash)?.[1];
  const presence = useTrialPresence(Boolean(session && !open));
  if (!session && user?.trial && group && !presence.joined) return <main className="trial-page">
    <header><a href="/">groundwork</a><span>Group practice</span><button type="button" data-install-groundwork="">Install app</button><StudioSignOut mode="picker" /></header>
    <div className="trial-layout">
      <section><h1>Join the group</h1><p>Your facilitator sees counts of signed-in accounts, visible editors and recent edits. Use a separate account for each participant.</p></section>
      <section className="trial-detail"><h2>What you share</h2>
        <p>Joining links this session to the group. Groundwork records the time your editor was visible and when you made a change. Drawings, files and feedback stay private.</p>
        <p>The group closes after two hours or when the facilitator ends it. You can sign out at any time.</p>
        {presence.problem && <p role="alert">{presence.problem}</p>}
        <button className="trial-start" disabled={presence.busy} onClick={()=>void presence.join(group)}>{presence.busy ? "Joining…" : "Join monitored session"}</button>
        <a href="/trial">Practice without group monitoring</a>
      </section>
    </div>
  </main>;
  if (session) {
    const switchesStudy = (next: GuideBrief) => next.id === "custom" || next.id !== session.brief.id;
    return <>
      <LocalStudio trial={session.design} onTrialEdit={presence.edited}
        describeRestore={drawing => {
          const next = recoveredBrief(drawing);
          const size = drawing.room.widthMm + " × " + drawing.room.depthMm + " mm";
          return next.title + " · " + size + (switchesStudy(next)
            ? ". Opening this drawing switches the guide and clears current task results and feedback. Download anything you need first."
            : ". Your current guide and task results will stay in this tab.");
        }}
        onRestore={drawing => {
          const next = recoveredBrief(drawing);
          if (switchesStudy(next)) {
            start({brief:next,design:drawing,start:performance.now(),record:false,switched:true});
          }
        }}
        guide={<>{presence.problem && <span role="status">{presence.problem}</span>}
          <button className="cad-button" aria-haspopup="dialog" onClick={()=>setOpen(true)}>Trial guide</button></>}/>
      <Guide key={session.start} session={session} open={open} setOpen={setOpen}/>
    </>;
  }
  return <main className="trial-page">
    <header><a href="/">groundwork</a><span>{presence.joined ? "Group monitoring on" : "Practice session"}</span><button type="button" data-install-groundwork="">Install app</button><StudioSignOut mode="picker" /></header>
    <div className="trial-layout">
      <section><h1>Choose a study</h1><p>Explore a sample plan, make a change and review the result. Your practice drawing stays in this tab.</p>
        <div className="trial-options">{briefs.map((b,i)=><button key={b.id} aria-pressed={brief===b} onClick={()=>select(b)}>
          <span>0{i+1}</span><strong>{b.title}</strong><small>{b.width/1000} × {b.depth/1000} m</small>
        </button>)}</div>
      </section>
      <section className="trial-detail" aria-labelledby="trial-brief"><div aria-live="polite">
        <h2 id="trial-brief">{brief.title}</h2>
        <svg viewBox="-30 -30 360 250" role="img" aria-label={"Schematic footprint for "+brief.title}>
          <defs><pattern id="trial-grid" width="15" height="15" patternUnits="userSpaceOnUse"><path d="M15 0H0V15" fill="none" stroke="#c8d6ce" strokeWidth=".8"/></pattern></defs>
          <path fill="url(#trial-grid)" d="M-30 -30h360v250h-360z"/>
          <g fill="none" stroke="currentColor" strokeWidth="4" transform={"translate(15 "+(94-135*brief.depth/brief.width)+") scale(1 "+(1.5*brief.depth/brief.width)+")"}>
            <path d="M0 180V0H270V180H90M60 180H0"/>
            <path d={"M"+270*brief.split+" 0v76m0 28v76"}/>
            {brief.id==="three" && <path d="M135 60H270M135 120H270"/>}
            {brief.id==="office" && <path d="M40 42h50v26H40zM180 42h50v26h-50z"/>}
          </g>
        </svg>
        <p>{brief.goal}</p></div>
        <p>Use sample data only. This temporary workspace clears when you reload or leave. Downloads remain on your device. Studies are schematic and unsuitable for construction.</p>
        <label><input type="checkbox" checked={record} onChange={e=>consent(e.target.checked)}/> Keep my feedback in this tab, including task results, elapsed time and error counts. Optional. I can discard it or download a private copy. No feedback is sent.</label>
        <button className="trial-start" onClick={()=>start({brief,record,start:performance.now(),design:study(brief)})}>Open study <span aria-hidden="true">↗</span></button>
        <small>Participation is voluntary. You can stop at any time. During a scheduled trial, speak to your facilitator for help or to withdraw. <a href="/privacy.html">Privacy</a></small>
      </section>
    </div>
  </main>
}
