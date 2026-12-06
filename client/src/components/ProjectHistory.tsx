import { useCallback, useEffect, useRef, useState } from "react";
import {
  createProjectRevision,
  createProjectShareLink,
  getProject,
  getProjectShareHistory,
  getRetainedIssueFile,
  listProjectRevisions,
  restoreProjectRevision,
  revokeProjectShareLink,
} from "../api";
import { useAuth } from "../auth";
import type { Design, Project, ProjectReviewIssue, ProjectRevision, ProjectShareLink, ProjectShareScope, ProjectType } from "../types";
import type { buildSavedReviewFiles } from "../lib/reviewPackage";
import { Badge, Button, Input, Modal } from "./ui";
import { useToast } from "./Toast";
import { timeAgo } from "../lib/format";

type PreparedDrawingIssue = Awaited<ReturnType<typeof buildSavedReviewFiles>>;
type CreatedShare = Awaited<ReturnType<typeof createProjectShareLink>>;

export function ProjectHistory({
  projectId,
  role,
  currentDesign,
  currentRevision,
  sharingBlocked,
  onRestored,
}: {
  projectId: string;
  role: NonNullable<Project["role"]>;
  currentDesign: Design;
  currentRevision: number;
  sharingBlocked: boolean;
  onRestored: (state: { design: Design | null; projectType: ProjectType; widthMm: number; depthMm: number }) => void;
}) {
  const canWrite = role !== "viewer";
  const canShare = role === "owner";
  const { user } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [revisions, setRevisions] = useState<ProjectRevision[]>([]);
  const [links, setLinks] = useState<ProjectShareLink[]>([]);
  const [shareScope, setShareScope] = useState<ProjectShareScope>();
  const [snapshotName, setSnapshotName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [newLink, setNewLink] = useState<{ id: string; url: string; revision: number; issue?: ProjectReviewIssue } | null>(null);
  const [prepared, setPrepared] = useState<PreparedDrawingIssue | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const busyRef = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const alive = useRef(false);
  const accountId = user?.id;
  const scope = useRef({ projectId, role, open, accountId });
  scope.current = { projectId, role, open, accountId };
  const scopeGeneration = useRef(0);
  const requestGeneration = useRef(0);

  useEffect(() => { alive.current = true; return () => { alive.current = false; scopeGeneration.current += 1; requestGeneration.current += 1; }; }, []);

  useEffect(() => {
    scopeGeneration.current += 1; requestGeneration.current += 1;
    setOpen(false); setRevisions([]); setLinks([]); setShareScope(undefined); setSnapshotName(""); setNewLink(null); setPrepared(null);
    setBusy(null); busyRef.current = null; setLoading(false); loadingRef.current = false; setLoadError("");
  }, [projectId, role, accountId]);

  useEffect(() => { setPrepared(null); }, [currentRevision, sharingBlocked, open]);

  const load = useCallback(async () => {
    if (!scope.current.open || scope.current.projectId !== projectId || scope.current.role !== role) return;
    const generation = scopeGeneration.current;
    const request = ++requestGeneration.current;
    const isCurrent = () => alive.current && scope.current.open && scope.current.projectId === projectId && scope.current.role === role && scope.current.accountId === accountId && generation === scopeGeneration.current && request === requestGeneration.current;
    loadingRef.current = true; setLoading(true); setLoadError("");
    try {
      const [nextRevisions, history] = await Promise.all([
        listProjectRevisions(projectId),
        canShare ? getProjectShareHistory(projectId, accountId) : undefined,
      ]);
      if (isCurrent()) {
        setRevisions(nextRevisions);
        setLinks(history?.links ?? []);
        setShareScope(history ? history.scope ?? "personal" : undefined);
      }
    } catch (cause) {
      if (isCurrent()) setLoadError(cause instanceof Error ? cause.message : "Could not load project history. Try again.");
    } finally {
      if (isCurrent()) { loadingRef.current = false; setLoading(false); }
    }
  }, [canShare, projectId, role, accountId]);

  useEffect(() => {
    if (open) void load();
    return () => { scopeGeneration.current += 1; requestGeneration.current += 1; };
  }, [open, load]);

  const beginAction = (key: string) => {
    if (busyRef.current || loadingRef.current || !scope.current.open) return null;
    busyRef.current = key; setBusy(key);
    const generation = scopeGeneration.current;
    return () => alive.current && scope.current.open && scope.current.projectId === projectId && scope.current.role === role && scope.current.accountId === accountId && generation === scopeGeneration.current;
  };

  const close = () => { if (!busyRef.current) setOpen(false); };

  const snapshot = async () => {
    if (!canWrite || !snapshotName.trim()) return;
    const isCurrent = beginAction("snapshot");
    if (!isCurrent) return;
    try {
      const created = await createProjectRevision(projectId, snapshotName.trim(), JSON.stringify(currentDesign));
      if (!isCurrent()) return;
      setRevisions((current) => [created, ...current]);
      setSnapshotName("");
      toast.push({ title: "Snapshot saved", tone: "success" });
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Snapshot failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  const restore = async (revision: ProjectRevision) => {
    if (!canWrite || busyRef.current || loadingRef.current) return;
    if (!window.confirm(`Restore “${revision.name}”? Current unsnapshotted changes will be replaced.`)) return;
    const isCurrent = beginAction(revision.id);
    if (!isCurrent) return;
    try {
      const restored = await restoreProjectRevision(projectId, revision.id, currentRevision);
      if (!isCurrent()) return;
      onRestored({ design: restored.design, projectType: restored.projectType as ProjectType, widthMm: restored.widthMm, depthMm: restored.depthMm });
      toast.push({ title: "Snapshot restored", description: revision.name, tone: "success" });
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Restore failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  async function showCreatedLink(created: CreatedShare, isCurrent: () => boolean) {
    if (!isCurrent()) return;
    const url = new URL(created.url, window.location.origin).href;
    setNewLink({ id: created.id, url, revision: created.pinnedRevision, issue: created.issue });
    try {
      const history = await getProjectShareHistory(projectId, accountId);
      if (isCurrent()) {
        setLinks(history.links);
        setShareScope(history.scope ?? "personal");
      }
    } catch {
      if (isCurrent()) setLoadError("Your link was created, but the link list could not be refreshed. Retry to refresh the list.");
    }
    if (!isCurrent()) return;
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    if (isCurrent()) toast.push({ title: created.issue ? "Drawing issue published" : "Model link created", description: `Pinned to revision ${created.pinnedRevision}.`, tone: "success" });
  }

  const share = async () => {
    if (!canShare || sharingBlocked || shareScope !== "personal") return;
    const isCurrent = beginAction("share");
    if (!isCurrent) return;
    try {
      await showCreatedLink(await createProjectShareLink(projectId, currentRevision), isCurrent);
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Could not create share link", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  const prepareIssue = async () => {
    if (!canShare || sharingBlocked || !accountId) return;
    const isCurrent = beginAction("prepare-issue");
    if (!isCurrent) return;
    setPrepared(null);
    try {
      const project = await getProject(projectId, accountId);
      if (project.revision !== currentRevision) throw new Error("The saved revision changed. Reload the project and try again.");
      const { buildSavedReviewFiles, REVIEW_ISSUE_MAX_BYTES, reviewFileStem } = await import("../lib/reviewPackage");
      const candidate = await buildSavedReviewFiles(project, reviewFileStem(project.name));
      if (candidate.artifacts.reduce((sum, artifact) => sum + artifact.byteLength, 0) > REVIEW_ISSUE_MAX_BYTES) {
        throw new Error("This PDF and DXF exceed the 2.5 MiB issue limit. Reduce the sheet set and prepare it again.");
      }
      if (isCurrent()) setPrepared(candidate);
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Could not prepare the drawing issue", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  const publishIssue = async () => {
    if (!canShare || sharingBlocked || !accountId || prepared?.manifest.savedRevision !== currentRevision) return;
    const isCurrent = beginAction("publish-issue");
    if (!isCurrent) return;
    try {
      const { encodeDrawingIssue } = await import("../lib/reviewPackage");
      const input = await encodeDrawingIssue(prepared);
      if (!isCurrent()) return;
      const created = await createProjectShareLink(projectId, currentRevision, undefined, { input, accountId });
      if (!created.issue) throw new Error("The server did not confirm the issued files. Refresh the link list before retrying.");
      if (isCurrent()) setPrepared(null);
      await showCreatedLink(created, isCurrent);
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Could not confirm the drawing issue", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  const downloadIssue = async (link: ProjectShareLink) => {
    if (!canShare || !accountId || !link.issue) return;
    const isCurrent = beginAction(`archive-${link.id}`);
    if (!isCurrent) return;
    try {
      const [{ buildRetainedIssueArchive }, { zipFiles, downloadBlob }, history] = await Promise.all([
        import("../lib/reviewPackage"), import("../lib/download"), getProjectShareHistory(projectId, accountId),
      ]);
      if (!isCurrent()) return;
      const retained = history.links.find(item => item.id === link.id);
      if (!retained?.issue || retained.issue.manifestSha256 !== link.issue.manifestSha256) throw new Error("This issue was removed or has changed. Refresh project history.");
      const entries = await buildRetainedIssueArchive(retained.issue, retained.decisions, kind => getRetainedIssueFile(projectId, link.id, kind, accountId));
      const zip = await zipFiles(entries);
      if (isCurrent()) downloadBlob(`drawing-issue-r${link.pinnedRevision}-${link.issue.manifestSha256.slice(0, 12)}.zip`, zip);
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Issue archive could not be downloaded", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  const revoke = async (link: ProjectShareLink) => {
    if (!canShare) return;
    const isCurrent = beginAction(link.id);
    if (!isCurrent) return;
    try {
      await revokeProjectShareLink(projectId, link.id);
      if (!isCurrent()) return;
      setLinks((current) => current.map((item) => item.id === link.id ? { ...item, active: false, revokedAt: Date.now() / 1000 } : item));
      setNewLink((current) => current?.id === link.id ? null : current);
    } catch (err) {
      if (isCurrent()) toast.push({ title: "Could not revoke link", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally { if (isCurrent()) { busyRef.current = null; setBusy(null); } }
  };

  return <>
    <Button variant="secondary" size="sm" onClick={() => { loadingRef.current = true; setLoading(true); setLoadError(""); setOpen(true); }} aria-label="Open project history" aria-haspopup="dialog">
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12a9 9 0 109-9 9 9 0 00-7 3" /><path d="M3 4v5h5M12 7v5l3 2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      History
    </Button>
    <Modal open={open} onClose={close} title={canShare ? "Project history & sharing" : "Project history"}>
      <div className="space-y-5">
        {loadError && <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-3"><p role="alert" className="text-xs leading-relaxed text-rose-300">{loadError}</p><Button variant="secondary" size="sm" className="mt-2" onClick={() => void load()} disabled={Boolean(busy)} loading={loading}>Retry</Button></div>}
        {busy && <p role="status" className="text-xs text-slate-400">{({ snapshot: "Saving your snapshot…", share: "Creating your model link…", "prepare-issue": "Preparing the saved PDF and DXF…", "publish-issue": "Publishing the captured PDF and DXF…" } as Record<string, string>)[busy] ?? "Updating your project…"}</p>}
        {canWrite && <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Save current design</p>
          <form className="mt-2 flex items-end gap-2" onSubmit={event => { event.preventDefault(); void snapshot(); }}>
            <div className="min-w-0 flex-1"><Input label="Snapshot name" placeholder="e.g. Client review" value={snapshotName} onChange={(e) => setSnapshotName(e.target.value)} disabled={Boolean(busy) || loading} /></div>
            <Button type="submit" size="sm" loading={busy === "snapshot"} disabled={!snapshotName.trim() || Boolean(busy) || loading}>Save</Button>
          </form>
          <p className="mt-1 text-xs text-slate-500">Snapshots are encrypted at rest and owned by this account.</p>
        </div>}
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Snapshots</p>
          {loading ? <p role="status" className="mt-2 text-sm text-slate-400">Loading project history…</p> : revisions.length === 0 ? !loadError && <p className="mt-2 text-sm text-slate-500">No named snapshots yet.</p> : <div className="mt-2 space-y-2">
            {revisions.map((revision) => <div key={revision.id} className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-slate-200">{revision.name}</p><p className="text-xs text-slate-500">{timeAgo(revision.createdAt)}</p></div>
              {canWrite && <Button variant="ghost" size="sm" onClick={() => void restore(revision)} loading={busy === revision.id} disabled={Boolean(busy) || loading}>Restore</Button>}
            </div>)}
          </div>}
        </div>
        {canShare && <div>
          <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 flex-1"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Review links</p><p className="mt-1 text-xs text-slate-500">Publish the saved PDF and DXF together to record decisions on those exact files. Links expire after 7 days.</p></div></div>
          {shareScope === "organization" && <p className="mt-1 text-xs text-slate-400">Current organization members must sign in to open the issue.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void prepareIssue()} loading={busy === "prepare-issue"} disabled={Boolean(busy) || loading || sharingBlocked || !accountId}>Prepare drawing issue</Button>
            {shareScope === "personal" && <Button size="sm" variant="outline" onClick={() => void share()} loading={busy === "share"} disabled={Boolean(busy) || loading || sharingBlocked}>Create model-only link</Button>}
          </div>
          {sharingBlocked && <p role="status" className="mt-2 text-xs text-amber-200">Resolve pending changes and save or reload the project before creating a link.</p>}
          {prepared?.manifest.savedRevision === currentRevision && !sharingBlocked && <div className="mt-3 space-y-2 rounded-lg border border-slate-700 p-3 text-xs">
            <p className="font-medium text-slate-100">Files for revision {currentRevision}</p>
            <ul className="space-y-1 text-slate-300" aria-label="Prepared drawing files">{prepared.artifacts.map(file => <li className="break-all" key={file.kind}>{file.name} · {Math.ceil(file.byteLength / 1024)} KiB</li>)}</ul>
            {(prepared.manifest.reviewWarnings.length > 0 || prepared.manifest.dxf.warnings.length > 0) && <details className="text-amber-200" open>
              <summary>Drawing scope and warnings</summary>
              <ul className="mt-1 list-disc space-y-1 pl-4">{Array.from(new Set([...prepared.manifest.reviewWarnings, ...prepared.manifest.dxf.warnings])).map(warning => <li key={warning}>{warning}</li>)}</ul>
            </details>}
            <Button size="sm" onClick={() => void publishIssue()} loading={busy === "publish-issue"} disabled={Boolean(busy) || loading}>Publish drawing issue</Button>
          </div>}
          {newLink && <div className="mt-2 break-all rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2 text-xs text-emerald-300"><p className="font-medium">{newLink.issue ? "Drawing issue" : "Model-only link"} · revision {newLink.revision}</p><a className="underline" href={newLink.url}>{newLink.url}</a></div>}
          {!loading && !loadError && links.length === 0 && <p className="mt-2 text-xs text-slate-500">No read-only links yet.</p>}
          <div className="mt-2 space-y-2">{!loading && links.map(link => <div key={link.id} className="rounded-lg border border-slate-800 px-2 py-1.5 text-xs">
            <div className="flex items-center gap-2"><Badge tone={link.active ? "emerald" : "slate"}>{link.active ? "Active" : "Inactive"}</Badge><span className="flex-1 text-slate-400">{link.pinnedRevision == null ? "Live view" : `${link.issue ? "Drawing issue" : "Model-only link"} · revision ${link.pinnedRevision}`} · expires {new Date(link.expiresAt * 1000).toLocaleDateString()}</span>{link.active && <Button variant="ghost" size="sm" onClick={() => void revoke(link)} loading={busy === link.id} disabled={Boolean(busy) || loading}>Revoke</Button>}</div>
            {link.issue && <Button variant="ghost" size="sm" onClick={() => void downloadIssue(link)} loading={busy === `archive-${link.id}`} disabled={Boolean(busy) || loading || !accountId}>Download issue archive</Button>}
            {Boolean(link.decisions?.length) && <ul className="mt-2 space-y-1" aria-label="Recorded review decisions">
              {link.decisions.map(decision => <li key={decision.reviewerId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400">
                <Badge tone={decision.decision === "approved" ? "emerald" : "amber"}>{decision.decision === "approved" ? "Approved" : "Changes requested"}</Badge>
                <span className="break-all">{decision.reviewerName}</span><time dateTime={new Date(decision.decidedAt * 1000).toISOString()}>{new Date(decision.decidedAt * 1000).toLocaleString()}</time>{decision.manifestSha256 && <span title={decision.manifestSha256}>Issue {decision.manifestSha256.slice(0, 12)}</span>}
              </li>)}
            </ul>}
          </div>)}</div>
          {links.length > 0 && <Button className="mt-2" variant="ghost" size="sm" onClick={() => void load()} disabled={Boolean(busy) || loading}>Refresh links and decisions</Button>}
        </div>}
      </div>
    </Modal>
  </>;
}
