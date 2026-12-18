import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../api";

function send(group:string, event:"join"|"visible"|"edit", signal?:AbortSignal) {
  return request("/api/trial-monitor/pulse", { method:"POST", body:JSON.stringify({ group,event }),signal });
}

export function useTrialPresence(editorVisible:boolean) {
  const [joined,setJoined] = useState("");
  const [problem,report] = useState("");
  const [busy,setBusy] = useState(false);
  const pending = useRef(0);
  const trigger = useRef<()=>void>(()=>{});
  const edited = () => {
    if (joined && !document.hidden) {
      pending.current = performance.now();
      trigger.current();
    }
  };
  async function join(group:string) {
    if (busy) return;
    setBusy(true);
    try {
      await send(group,"join");
      setJoined(group);
      report("");
    } catch(error) {
      report(error instanceof ApiError && error.status === 403 ? "Use a participant account to join." :
        error instanceof ApiError && error.status === 410 ? "This group has ended. Ask your facilitator for a new link." :
        "Could not join the group. Check your connection and try again.");
    } finally { setBusy(false); }
  }

  useEffect(()=>{
    if (!joined || !editorVisible) return;
    const controller = new AbortController();
    let sending = false, stopped = false, nextEdit = 0;
    async function pulse() {
      if (sending || stopped || document.hidden) return;
      const change = pending.current;
      const recent = change > 0 && performance.now()-change < 30000;
      sending = true;
      try {
        await send(joined,recent ? "edit" : "visible",controller.signal);
        if (controller.signal.aborted) return;
        if (recent) nextEdit = performance.now()+15000;
        if (change === pending.current) pending.current = 0;
        report("");
      } catch(error) {
        if (controller.signal.aborted) return;
        stopped = error instanceof ApiError && [401,403,410].includes(error.status);
        report(stopped ? "Group monitoring stopped" : "Group connection interrupted");
      } finally { sending = false; }
    }
    trigger.current = () => { if (performance.now() >= nextEdit) void pulse(); };
    const timer = window.setInterval(()=>void pulse(),25000);
    document.addEventListener("visibilitychange",pulse);
    void pulse();
    return () => {
      stopped = true;
      trigger.current = ()=>{};
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",pulse);
    };
  },[joined,editorVisible]);
  return {joined,edited,join,busy,problem};
}
