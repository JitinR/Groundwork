import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, getSharedProject, getShareDecision, recordShareDecision, reviewIssueArtifactUrl } from "../api";
import { useAuth } from "../auth";
import { Logo } from "../components/Logo";
import { Button, Select, Spinner } from "../components/ui";
import type { CadViewportApi } from "../editor/CadViewport";
import { download } from "../lib/download";
import { resolveModelType } from "../lib/modules";
import type { PresentationApi } from "../lib/presentation";
import type { CameraWaypoint, CommunityDesign, Design, InfraDesign, InfraKind, ProjectReviewIssue, ProjectShareDecision, SharedProject as SharedProjectData } from "../types";
import { PROJECT_TYPE_LABELS } from "../types";
import "./shared-project.css";

const Canvas3D = lazy(() => import("../editor/Canvas3D").then((module) => ({ default: module.Canvas3D })));
const CommunityScene = lazy(() => import("../editor/CommunityScene").then((module) => ({ default: module.CommunityScene })));
const InfraScene = lazy(() => import("../editor/InfraScene").then((module) => ({ default: module.InfraScene })));
const CadViewport = lazy(() => import("../editor/CadViewport").then((module) => ({ default: module.CadViewport })));
const noop = () => undefined;
type Preview = { kind: "house"; design: Design } | { kind: "cad"; design: Design; objectCount: number; levelCount: number } | { kind: "community"; design: CommunityDesign } | { kind: "infra"; design: InfraDesign } | { kind: "empty"; message: string } | { kind: "unavailable"; message: string };
type SharedResult = {
  viewKey: string;
  project?: SharedProjectData;
  error?: string;
  signInRequired?: boolean;
};
type Detail = { label: string; value: string };
const infraTypes: InfraKind[] = ["highway", "airport", "ports", "dams"];
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;
const hasNumbers = (value: unknown, keys: string[]) => record(value) && keys.every((key) => finite(value[key]));
const numericItems = (value: unknown, keys: string[]) => Array.isArray(value) && value.every((item) => record(item) && typeof item.id === "string" && hasNumbers(item, keys));
const optionalArray = (value: unknown) => value === undefined || Array.isArray(value);
const formatNumber = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });
const formatDate = (seconds: number) => finite(seconds) && !Number.isNaN(new Date(seconds * 1000).getTime()) ? new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Unavailable";

/** Validate the saved payload without seeding a replacement model. */
function previewFor(project: SharedProjectData): Preview {
  const design: unknown = project.design;
  if (design === null || design === undefined) return { kind: "empty", message: "The owner has not saved a design for this project yet." };
  const unavailable = (message = "The saved design is incomplete. Its original data is available below."): Preview => ({ kind: "unavailable", message });
  if (!record(design)) return unavailable();
  const modelType = resolveModelType(project.projectType);
  const cadSource = record(design.community) ? design.community : record(design.infra) ? design.infra : design;
  if (record(design.cad) && Array.isArray(cadSource.drafts) && cadSource.drafts.length > 0) {
    if (!numericItems(cadSource.drafts, ["x", "z", "w", "d", "rotationDeg"])) return unavailable();
    const levels = cadSource.levels ?? design.cad.levels;
    return {
      kind: "cad",
      design: design as unknown as Design,
      objectCount: cadSource.drafts.length,
      levelCount: Array.isArray(levels) ? levels.length : 0,
    };
  }
  if (infraTypes.includes(modelType as InfraKind)) {
    const infra = design.infra;
    if (!record(infra) || infra.kind !== modelType) return unavailable("This project does not contain a saved infrastructure model for its project type.");
    const required: Record<InfraKind, string[]> = {
      highway: ["lanes", "laneWidthM", "medianM", "shoulderM", "pavementThicknessMm", "embankmentHeightM", "culverts", "interchanges", "terrainRoughnessM"],
      airport: ["runways", "runwayLengthM", "runwayWidthM", "runwayHeadingDeg", "taxiways", "apronDepthM", "terminalAreaM2", "stands"],
      ports: ["berths", "berthLengthM", "draftM", "quayWidthM", "breakwaterLengthM", "containerYardM2", "cranes", "warehouses", "channelDepthM"],
      dams: ["heightM", "crestLengthM", "crestWidthM", "upstreamSlope", "downstreamSlope", "freeboardM", "reservoirAreaM2", "spillwayCapacityCumec", "spillwayGates", "gateWidthM", "gateHeightM", "groutCurtainDepthM"],
    };
    const kind = modelType as InfraKind;
    if (!hasNumbers(infra[kind], required[kind]) || !optionalArray(infra.facilities) || !optionalArray(infra.drafts)) return unavailable();
    return { kind: "infra", design: infra as unknown as InfraDesign };
  }
  if (modelType !== "house") {
    const community = design.community;
    if (!record(community) || !record(community.land) || !positive(community.land.width) || !positive(community.land.depth)
      || !["m", "ft", "yd"].includes(String(community.land.unit)) || !record(community.parking)
      || !["none", "surface", "underground"].includes(String(community.parking.mode))
      || !numericItems(community.towers, ["x", "z", "floors", "unitsPerFloor", "unitWidth", "unitDepth", "floorHeight"])
      || !numericItems(community.amenities, ["x", "z", "rotY", "w", "d", "h"])
      || !numericItems(community.exteriors, ["x", "y", "w", "h"])
      || !numericItems(community.interiors, ["floor", "x", "z", "w", "d"])) return unavailable();
    if (community.parking.mode === "underground" && !hasNumbers(community.parking.underground, ["levels", "floorHeight", "foundationDepth", "rampWidth", "rampLength"])) return unavailable();
    return { kind: "community", design: community as unknown as CommunityDesign };
  }
  const room = design.room;
  if (!record(room) || !positive(room.widthMm) || !positive(room.depthMm) || !positive(room.wallHeightMm)
    || typeof room.floorColor !== "string" || typeof room.wallColor !== "string"
    || !numericItems(design.furniture, ["x", "z", "rotationDeg", "scale"])
    || !(design.furniture as Record<string, unknown>[]).every((item) => typeof item.type === "string" && typeof item.color === "string")) return unavailable();
  if (design.curtains != null && (!record(design.curtains) || !hasNumbers(design.curtains, ["heightPercent", "widthPercentPerPanel"]))) return unavailable();
  return { kind: "house", design: design as unknown as Design };
}

function detailsFor(preview: Preview): Detail[] {
  if (preview.kind === "cad") return [
    { label: "CAD objects", value: formatNumber(preview.objectCount) },
    { label: "Authored levels", value: formatNumber(preview.levelCount) },
  ];
  if (preview.kind === "house") return [
    { label: "Room dimensions", value: `${formatNumber(preview.design.room.widthMm / 1000)} × ${formatNumber(preview.design.room.depthMm / 1000)} m` },
    { label: "Wall height", value: `${formatNumber(preview.design.room.wallHeightMm / 1000)} m` },
    { label: "Furniture & fixtures", value: formatNumber(preview.design.furniture.length) },
    { label: "Curtains", value: preview.design.curtains?.enabled ? "Included" : "None" },
  ];
  if (preview.kind === "community") return [
    { label: "Site dimensions", value: `${formatNumber(preview.design.land.width)} × ${formatNumber(preview.design.land.depth)} ${preview.design.land.unit}` },
    { label: "Buildings", value: formatNumber(preview.design.towers.length) },
    { label: "Interior rooms", value: formatNumber(preview.design.interiors.length) },
    { label: "Amenities", value: formatNumber(preview.design.amenities.length) },
    { label: "Parking", value: preview.design.parking.mode === "none" ? "None" : preview.design.parking.mode === "surface" ? "Surface" : "Underground" },
  ];
  if (preview.kind === "infra") {
    const { design } = preview;
    const details: Detail[] = [{ label: "Model status", value: design.modelReady === false ? "Site only · not generated" : "Generated" }];
    if (design.kind === "highway" && design.highway) details.push({ label: "Traffic lanes", value: formatNumber(design.highway.lanes) }, { label: "Lane width", value: `${formatNumber(design.highway.laneWidthM)} m` });
    if (design.kind === "airport" && design.airport) details.push({ label: "Runways", value: formatNumber(design.airport.runways) }, { label: "Runway dimensions", value: `${formatNumber(design.airport.runwayLengthM)} × ${formatNumber(design.airport.runwayWidthM)} m` });
    if (design.kind === "ports" && design.ports) details.push({ label: "Berths", value: formatNumber(design.ports.berths) }, { label: "Berth length", value: `${formatNumber(design.ports.berthLengthM)} m` });
    if (design.kind === "dams" && design.dams) details.push({ label: "Dam height", value: `${formatNumber(design.dams.heightM)} m` }, { label: "Crest length", value: `${formatNumber(design.dams.crestLengthM)} m` });
    details.push({ label: "Facility groups", value: formatNumber(design.facilities?.length ?? 0) });
    return details;
  }
  return [];
}

class SharedViewportBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div className="shared-project__empty" role="status"><ModelIcon /><h3>3D preview unavailable</h3><p>Your browser could not display this model. You can still review its details and saved design data below.</p></div> : this.props.children; }
}

function ModelIcon() {
  return <svg viewBox="0 0 48 48" width="48" height="48" fill="none" aria-hidden="true"><path d="m24 4 17 10v20L24 44 7 34V14L24 4Zm0 0v20m17-10L24 24 7 14m17 10v20" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>;
}

type ReviewState = { kind: "loading" | "ready" } | { kind: "recorded"; decision: ProjectShareDecision } | { kind: "unavailable"; message: string; canRetry: boolean };

function IssuedDrawingFiles({ token, issue, canDownload }: { token: string; issue: ProjectReviewIssue; canDownload: boolean }) {
  return <div className="shared-project__issued-files">
    <p className="font-medium">Issued files</p>
    <ul aria-label="Issued PDF and DXF">
      {issue.artifacts.map(file => <li key={file.kind}>
        {canDownload ? <a className="underline" href={reviewIssueArtifactUrl(token, file.kind)} download={file.name}>{file.name}</a> : <span>{file.name}</span>}
        <span className="text-xs">{formatNumber(file.byteLength / 1024)} KiB</span>
      </li>)}
    </ul>
    {Boolean(issue.warnings?.length) && <details>
      <summary>Drawing scope and warnings</summary>
      <ul className="list-disc space-y-1 pl-4">{issue.warnings?.map(warning => <li key={warning}>{warning}</li>)}</ul>
    </details>}
    <details>
      <summary>SHA-256 checksums</summary>
      {canDownload && <a className="underline" href={reviewIssueArtifactUrl(token, "manifest")} download="groundwork-issue-manifest.json">Download issue manifest</a>}
      <dl>
        <div><dt>Issue manifest</dt><dd><code>{issue.manifestSha256}</code></dd></div>
        {issue.artifacts.map(file => <div key={file.kind}><dt>{file.name}</dt><dd><code>{file.sha256}</code></dd></div>)}
      </dl>
    </details>
  </div>;
}

function MemberReview({ token, accountId, reviewer, revision, issue }: { token: string; accountId: string; reviewer: string; revision: number; issue?: ProjectReviewIssue }) {
  const [state, setState] = useState<ReviewState>({ kind: "loading" });
  const [selection, setSelection] = useState<ProjectShareDecision["decision"] | "">("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const lifecycle = useRef<AbortController | null>(null);
  const manifestSha256 = issue?.manifestSha256;

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    setState({ kind: "loading" });
    setError("");
    void getShareDecision(token, accountId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.revision !== revision || (result.manifestSha256 ?? undefined) !== manifestSha256 || (result.decision && (result.decision.manifestSha256 ?? undefined) !== manifestSha256)) {
        setState({ kind: "unavailable", message: "Reload the share link to verify its saved revision and issued files.", canRetry: false });
      }
      else setState(result.decision ? { kind: "recorded", decision: result.decision } : { kind: "ready" });
    }).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      setState({ kind: "unavailable", message: err instanceof Error ? err.message : "Could not check review access.", canRetry: !(err instanceof ApiError && [401, 403, 404, 409].includes(err.status)) });
    });
    return () => controller.abort();
  }, [accountId, attempt, manifestSha256, revision, token]);

  async function submit() {
    const controller = lifecycle.current;
    if (state.kind !== "ready" || !selection || pending || !controller || controller.signal.aborted) return;
    setPending(true);
    setError("");
    try {
      const result = await recordShareDecision(token, accountId, revision, selection, controller.signal, manifestSha256);
      if (controller.signal.aborted) return;
      if (result.decision.revision !== revision || (result.decision.manifestSha256 ?? undefined) !== manifestSha256) {
        setState({ kind: "unavailable", message: "Reload the link to check the recorded decision against this issue.", canRetry: false });
      } else {
        setState({ kind: "recorded", decision: result.decision });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.code === "REVIEW_DECISION_EXISTS") setAttempt(value => value + 1);
      else if (err instanceof ApiError && [401, 403, 404, 409].includes(err.status)) setState({ kind: "unavailable", message: err.message, canRetry: false });
      else setError(err instanceof Error ? err.message : "Could not record your decision.");
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <>
    {issue && <IssuedDrawingFiles token={token} issue={issue} canDownload={state.kind === "recorded" || state.kind === "ready"} />}
    {state.kind === "loading" && <p role="status">Checking review access…</p>}
    {state.kind === "unavailable" && <div><p role="status">{state.message}</p>{state.canRetry && <Button className="mt-2" size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>Retry</Button>}</div>}
    {state.kind === "recorded" && <div role="status"><p className="font-semibold">{state.decision.decision === "approved" ? "Approved" : "Changes requested"}</p><p>Recorded by {state.decision.reviewerName} on {formatDate(state.decision.decidedAt)} for {issue ? "the issued files on " : "the model on "}revision {state.decision.revision}.</p></div>}
    {state.kind === "ready" && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>{issue ? "Your decision applies to the PDF and DXF listed above." : "Your decision applies to the saved model."} The owner will see your decision and name ({reviewer}).</p>
      <Select label={issue ? "Decision for these issued files" : "Decision for this revision"} disabled={pending} value={selection} onChange={event => setSelection(event.target.value as typeof selection)}>
        <option value="">Choose a decision</option>
        <option value="approved">Approve</option>
        <option value="changes_requested">Request changes</option>
      </Select>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" size="sm" disabled={!selection} loading={pending}>Record decision</Button>
    </form>}
  </>;
}

function RevisionReview({ token, revision, issue }: { token: string; revision: number; issue?: ProjectReviewIssue }) {
  const { user, status } = useAuth();
  const canCheckAccess = status === "authenticated" && user;
  return <section className="shared-project__detail-card" aria-label="Revision review">
    <h2>{issue ? "Review drawing issue" : "Review saved model"} · revision {revision}</h2>
    {issue && !canCheckAccess && <IssuedDrawingFiles token={token} issue={issue} canDownload={false} />}
    {status === "checking" ? <p role="status">Checking your sign-in…</p>
      : canCheckAccess ? <MemberReview key={`${token}-${user.id}-${revision}-${issue?.manifestSha256 ?? "model"}`} token={token} accountId={user.id} reviewer={user.username || `Reviewer ${user.id.slice(0, 12)}`} revision={revision} issue={issue} />
      : status === "unavailable" ? <p role="status">Reload this page to check your sign-in.</p>
      : <p>Project members can <Link to="/login" target="_blank" rel="noopener noreferrer" className="underline">open sign-in in a new tab</Link>, then reload this review to record a decision.</p>}
  </section>;
}

export function SharedProject() {
  const { token = "" } = useParams<{ token: string }>();
  const { user, status, signingOut } = useAuth();
  const accountId = status === "authenticated" && !signingOut ? user?.id : undefined;
  const viewKey = `${token}:${signingOut ? "signing-out" : accountId ?? status}`;
  const [state, setState] = useState<SharedResult | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const viewerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<PresentationApi | null>(null);
  const [cadApi, setCadApi] = useState<CadViewportApi | null>(null);
  const homeRef = useRef<CameraWaypoint | null>(null);
  const currentResult = state?.viewKey === viewKey ? state : null;
  const project = currentResult?.project;
  const error = currentResult?.error;
  const signInRequired = currentResult?.signInRequired;
  const preview = useMemo(() => project ? previewFor(project) : null, [project]);
  const details = useMemo(() => preview ? detailsFor(preview) : [], [preview]);

  useEffect(() => {
    apiRef.current = null;
    homeRef.current = null;
    setCameraReady(false);
    setCameraError("");
    if (!token) { setState({ viewKey, error: "This share link is missing its access token." }); return; }
    if (status === "checking" || signingOut) return;
    const controller = new AbortController();
    void getSharedProject(token, accountId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      if (!finite(next.expiresAt) || next.expiresAt * 1000 <= Date.now()) {
        setState({ viewKey, error: "This share link has expired. Ask the project owner for a new link." });
      } else if (next.scope === "organization" && !accountId) {
        setState({ viewKey, signInRequired: true });
      } else {
        setState({ viewKey, project: next });
      }
    }).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.code === "REVIEW_SIGN_IN_REQUIRED") setState({ viewKey, signInRequired: true });
      else setState({ viewKey, error: err instanceof Error ? err.message : "This share link is unavailable." });
    });
    return () => controller.abort();
  }, [accountId, signingOut, status, token, viewKey]);

  useEffect(() => {
    if (!project) return;
    let timer = 0;
    const checkExpiry = () => {
      const remaining = project.expiresAt * 1000 - Date.now();
      if (remaining <= 0) setState({ viewKey, error: "This share link has expired. Ask the project owner for a new link." });
      else timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    return () => window.clearTimeout(timer);
  }, [project, viewKey]);

  const onPresentationReady = useCallback((api: PresentationApi | null) => {
    apiRef.current = api;
    homeRef.current = api ? api.captureCameraWaypoint("Shared project overview") : null;
    setCameraReady(Boolean(api));
    // Editor pointer interactions are disabled; the shared viewer exposes camera controls only.
    viewerRef.current?.querySelectorAll("canvas, button").forEach((element) => {
      element.setAttribute("tabindex", "-1");
      if (element.tagName === "CANVAS") element.setAttribute("aria-label", "Read-only shared project model. Use the viewer controls to change the camera.");
    });
  }, []);

  const onCadReady = useCallback((api: CadViewportApi | null) => {
    setCadApi(api);
    if (!api) return;
    const canvas = viewerRef.current?.querySelector("canvas");
    if (canvas) {
      canvas.tabIndex = -1;
      canvas.setAttribute("aria-label", "Read-only shared CAD model");
    }
  }, []);

  const moveCamera = (action: "left" | "right" | "in" | "out" | "top" | "reset") => {
    const api = apiRef.current;
    if (!api) return;
    try {
      if (action === "reset" && homeRef.current) { api.showCameraWaypoint(homeRef.current); setCameraError(""); return; }
      const current = api.captureCameraWaypoint("Shared view");
      const [tx, ty, tz] = current.target;
      let dx = current.position[0] - tx, dy = current.position[1] - ty, dz = current.position[2] - tz;
      if (action === "left" || action === "right") {
        const angle = action === "left" ? -Math.PI / 8 : Math.PI / 8;
        const rotatedX = dx * Math.cos(angle) + dz * Math.sin(angle);
        dz = dz * Math.cos(angle) - dx * Math.sin(angle);
        dx = rotatedX;
      } else if (action === "top") { dy = Math.hypot(dx, dy, dz); dx = 0; dz = Math.max(dy * 0.005, 0.01); }
      else {
        const factor = action === "in" ? 0.82 : 1.22, distance = Math.hypot(dx, dy, dz);
        if ((action === "in" && distance < 0.5) || (action === "out" && distance > 1_000_000)) return;
        dx *= factor; dy *= factor; dz *= factor;
      }
      api.showCameraWaypoint({ ...current, position: [tx + dx, ty + dy, tz + dz] });
      setCameraError("");
    } catch { setCameraError("The camera controls are unavailable. Reload the page to reopen the model."); }
  };

  const exportDesign = () => {
    if (!project?.design) return;
    const filename = project.name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "shared-project";
    download(`${filename}.json`, JSON.stringify(project.design, null, 2), "application/json");
  };

  return <div className="shared-project">
    <a href="#shared-project-content" className="gw-skip-link">Skip to project</a>
    <header className="shared-project__header"><Link to="/" aria-label="Groundwork home"><Logo /></Link><Link to="/" className="shared-project__home-link">Back to home <span aria-hidden="true">↗</span></Link></header>
    {signInRequired ? <main id="shared-project-content" className="shared-project__status"><div><ModelIcon /><h1>Sign in to open this drawing issue</h1><p>Use an account that belongs to the organization that issued these files. Return here and reload after signing in.</p><Link to="/login" target="_blank" rel="noopener noreferrer" className="gw-link-button gw-button-primary">Open sign-in in a new tab</Link></div></main>
      : !project && !error ? <main id="shared-project-content" className="shared-project__status" aria-busy="true"><div><Spinner className="h-7 w-7" /><p className="gw-kicker">Opening shared project</p><h1>A closer look, together.</h1><p>Loading the project and its saved model.</p></div></main>
      : error ? <main id="shared-project-content" className="shared-project__status"><div><ModelIcon /><p className="gw-kicker">Shared project</p><h1>Share link unavailable</h1><p role="alert">{error}</p><Link to="/" className="gw-link-button gw-button-primary">Return to Groundwork <span aria-hidden="true">↗</span></Link></div></main>
      : project && preview ? <main id="shared-project-content" className="shared-project__main">
        <div className="shared-project__intro"><div><p className="gw-kicker">Groundwork / shared project</p><h1>{project.name}</h1><p>{PROJECT_TYPE_LABELS[project.projectType] ?? project.projectType}<span aria-hidden="true"> · </span>{project.pinnedRevision == null ? "Live view of the current saved project" : `Saved revision ${project.pinnedRevision}`}</p></div><span className="shared-project__readonly"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true"><path d="M5 7V5a3 3 0 0 1 6 0v2M4 7h8v7H4V7Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg> Read only</span></div>
        <div className="shared-project__layout">
          <section className="shared-project__model-panel" aria-labelledby="shared-model-title"><div className="shared-project__model-heading"><div><span className="shared-project__live-dot" /><h2 id="shared-model-title">Project model</h2></div><span>3D VIEW</span></div>
            <div className="shared-project__viewport" ref={viewerRef} role="group" aria-label={`${project.name}, read-only 3D model`} aria-describedby={preview.kind === "empty" || preview.kind === "unavailable" ? undefined : "shared-viewer-help"} key={token}>
              {preview.kind === "empty" || preview.kind === "unavailable" ? <div className="shared-project__empty"><ModelIcon /><h3>{preview.kind === "empty" ? "A design is still taking shape" : "Preview unavailable"}</h3><p>{preview.message}</p></div>
                : <SharedViewportBoundary key={`${token}-${project.id}`}><Suspense fallback={<div className="shared-project__empty" aria-busy="true"><Spinner className="h-6 w-6" /><p>Preparing the 3D model…</p></div>}>
                  {preview.kind === "cad" ? <CadViewport design={preview.design} selectedId={null} onSelect={noop} onPreview={noop} onCommit={noop} onRequestNumericFocus={noop} tool="select" discipline="coordination" workingElevation={0} displayMode="edges" projection="orthographic" snapEnabled={false} gridM={1} symmetric={false} readOnly onStatus={setCameraError} onApiReady={onCadReady} />
                    : preview.kind === "house" ? <Canvas3D design={preview.design} photoUrl={null} showPhoto={false} photoOpacity={0} selectedId={null} onSelect={noop} onChange={noop} onApiReady={onPresentationReady} />
                    : preview.kind === "community" ? <CommunityScene design={preview.design} selectedId={null} activeTool="select" onSelect={noop} onPresentationReady={onPresentationReady} visualization={project.design?.visualization} />
                      : <InfraScene infra={preview.design} activeTool="select" onSelect={noop} onPresentationReady={onPresentationReady} visualization={project.design?.visualization} />}
                </Suspense></SharedViewportBoundary>}
            </div>
            {preview.kind === "cad" && <div className="shared-project__camera-toolbar shared-project__camera-toolbar--cad" aria-label="Read-only CAD camera controls">
              <div className="shared-project__camera-buttons">
                <button type="button" disabled={!cadApi} onClick={() => cadApi?.setView("top")}>Plan</button>
                <button type="button" disabled={!cadApi} onClick={() => cadApi?.setView("front")}>Front</button>
                <button type="button" disabled={!cadApi} onClick={() => cadApi?.setView("iso")}>Isometric</button>
                <button type="button" disabled={!cadApi} onClick={() => cadApi?.fit()}>Fit</button>
              </div>
              <p id="shared-viewer-help">Use the controls to explore the saved CAD model.</p>
            </div>}
            {(preview.kind === "house" || preview.kind === "community" || preview.kind === "infra") && <div className="shared-project__camera-toolbar" aria-label="Read-only camera controls">
              <div className="shared-project__camera-buttons"><button type="button" disabled={!cameraReady} onClick={() => moveCamera("left")} aria-label="Orbit camera left" title="Orbit left">↶</button><button type="button" disabled={!cameraReady} onClick={() => moveCamera("right")} aria-label="Orbit camera right" title="Orbit right">↷</button><span /><button type="button" disabled={!cameraReady} onClick={() => moveCamera("in")} aria-label="Zoom in" title="Zoom in">+</button><button type="button" disabled={!cameraReady} onClick={() => moveCamera("out")} aria-label="Zoom out" title="Zoom out">−</button><span /><button type="button" disabled={!cameraReady} onClick={() => moveCamera("top")} aria-label="Show top view" title="Top view"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h10v10H3V3Zm0 5h10M8 3v10" /></svg></button><button type="button" disabled={!cameraReady} onClick={() => moveCamera("reset")} aria-label="Reset camera view" title="Reset view"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7a5 5 0 1 1 .6 4M3 3v4h4" /></svg></button></div>
              <p id="shared-viewer-help">Use the controls to explore the model.</p>
            </div>}
            {cameraError && <p className="shared-project__camera-error" role="status">{cameraError}</p>}
          </section>
          <aside className="shared-project__details" aria-label="Project details"><section className="shared-project__detail-card"><p className="gw-kicker">The project at a glance</p><h2>Design overview</h2><dl><div><dt>Project type</dt><dd>{PROJECT_TYPE_LABELS[project.projectType] ?? project.projectType}</dd></div>{preview.kind === "house" && finite(project.widthMm) && finite(project.depthMm) && <div><dt>Room dimensions</dt><dd>{formatNumber(project.widthMm / 1000)} × {formatNumber(project.depthMm / 1000)} m</dd></div>}<div><dt>Last updated</dt><dd>{formatDate(project.updatedAt)}</dd></div></dl></section>
            {details.length > 0 && <section className="shared-project__detail-card"><p className="gw-kicker">Saved model</p><h2>In the details</h2><dl>{details.map((detail) => <div key={detail.label}><dt>{detail.label}</dt><dd>{detail.value}</dd></div>)}</dl></section>}
            {project.pinnedRevision != null && project.reviewable !== false && preview.kind !== "empty" && preview.kind !== "unavailable" && <RevisionReview token={token} revision={project.pinnedRevision} issue={project.issue} />}
            <div className="shared-project__access-note"><svg viewBox="0 0 24 24" width="21" height="21" fill="none" aria-hidden="true"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Zm-3 9 2 2 4-4" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg><div><h3>Made for viewing</h3><p>Explore the saved design and its details. Project editing is available to the owner and their team.</p><p>Access expires {formatDate(project.expiresAt)}.</p></div></div>
          </aside>
        </div>
        {project.design && <details className="shared-project__raw"><summary><span>Saved design data</span><span className="shared-project__raw-label">JSON <span aria-hidden="true">+</span></span></summary><div className="shared-project__raw-content"><div><p>The original saved design, for a closer technical review.</p><button type="button" className="gw-button gw-button-secondary" onClick={exportDesign}>Download JSON <span aria-hidden="true">↓</span></button></div><pre>{JSON.stringify(project.design, null, 2)}</pre></div></details>}
        <footer className="shared-project__footer"><span>Groundwork Design Studio</span><span>Spaces worth shaping.</span></footer>
      </main> : null}
  </div>;
}
