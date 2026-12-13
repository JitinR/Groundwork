import { useEffect, useRef, useState } from "react";
import { CadWorkspace } from "../components/CadWorkspace";
import { useToast } from "../components/Toast";
import { cadLevels, executeCadCommand, validateDocument } from "../lib/cadModel";
import { measuredRoomPlanCommand } from "../lib/cadWorkspaceContext";
import { defaultDesign, type Design } from "../types";
import "../components/workspace.css";

// This draft is opt-in and independent of the signed-in project cache and sync queue.
const storageKey = "groundwork.local-studio.v1";

function openLocalDesign() {
  let problem = "";
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored !== null) {
      const design: Design = JSON.parse(stored);
      validateDocument(design);
      return { design, stored, problem };
    }
  } catch {
    problem = "The saved drawing could not be opened. Export your edits using Model JSON.";
  }
  const empty = defaultDesign();
  const level = cadLevels(empty)[0];
  const design = executeCadCommand(empty, measuredRoomPlanCommand(empty, level.id, level.elevation));
  return { design, stored: null, problem };
}

export default function LocalStudio() {
  const [initial] = useState(openLocalDesign);
  const [design, setDesign] = useState(initial.design);
  const [saved, setSaved] = useState(initial.stored !== null);
  const [dirty, setDirty] = useState(false);
  const previous = useRef(initial.stored);
  const toast = useToast();

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(next: Design) {
    setDesign(next);
    setDirty(true);
    setSaved(false);
  }

  function save() {
    try {
      if (localStorage.getItem(storageKey) !== previous.current) {
        toast.push({ title: "The browser copy changed", description: "Download Model JSON to keep these edits before reloading.", tone: "error" });
        return;
      }
      const serialized = JSON.stringify(design);
      localStorage.setItem(storageKey, serialized);
      previous.current = serialized;
      setSaved(true);
      setDirty(false);
      toast.push({ title: "Saved in this browser", description: "Reopen this page in the same browser to continue.", tone: "success" });
    } catch {
      toast.push({ title: "Browser storage unavailable", description: "Download Model JSON to keep a copy of the drawing.", tone: "error" });
    }
  }

  return <main className="local-studio">
    {initial.problem && <p role="alert">{initial.problem}</p>}
    <CadWorkspace
      design={design}
      onChange={edit}
      projectName="Local drawing"
      readOnly={false}
      saving={false}
      saved={saved}
      remoteRevision={null}
      onSave={save}
      projectControls={<>
        <a className="cad-button" href="/">Home</a>
        <a className="cad-button" href="/dashboard">My projects</a>
      </>}
    />
  </main>;
}
