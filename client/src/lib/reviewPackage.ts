import type { ProjectDetail, ProjectReviewIssue, ProjectReviewIssueInput, ProjectShareDecision, ReviewIssueArtifact } from "../types";
import { documentationFor } from "./documentation";
import { buildDxf, dxfExportScope } from "./dxf";
import { prepareReviewSheetPdf } from "./sheets";

type SavedReviewProject = Pick<ProjectDetail, "design" | "name" | "revision" | "updatedAt">;

export const REVIEW_ISSUE_MAX_BYTES = 2.5 * 1024 * 1024;

async function sha256Hex(bytes: BufferSource) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function reviewFileStem(projectName: string) {
  return projectName.trim().replace(/[^a-z\d_-]+/gi, "-").replace(/^[^a-z\d]+/i, "").slice(0, 80).toLowerCase() || "design";
}

export async function buildSavedReviewFiles(project: SavedReviewProject, filename: string) {
  if (!project.design) throw new Error("Save a design before creating a review package.");
  const savedAt = new Date(project.updatedAt * 1000).toISOString();
  const documentation = documentationFor(project.design);
  const design = { ...project.design, documentation: {
    ...documentation,
    issueDate: project.design.documentation?.issueDate || savedAt.slice(0, 10),
  } };
  const review = prepareReviewSheetPdf(design);
  if (review.errors.length) throw new Error(review.errors[0]);
  const pdf = new Blob([review.build(project.name)], { type: "application/pdf" });
  const dxf = buildDxf(design);
  const files: { kind: ReviewIssueArtifact["kind"]; name: string; content: Blob | string }[] = [
    { kind: "pdf", name: `${filename}-review-sheets.pdf`, content: pdf },
    { kind: "dxf", name: `${filename}.dxf`, content: dxf },
  ];
  const artifacts = await Promise.all(files.map(async ({ kind, name, content }) => {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : await content.arrayBuffer();
    const sha256 = await sha256Hex(bytes);
    return { kind, name, content, byteLength: bytes.byteLength, sha256 };
  }));
  const manifest = {
    version: 1,
    purpose: "Design review",
    projectName: project.name,
    savedRevision: project.revision,
    savedAt,
    artifacts: artifacts.map(({ name, byteLength, sha256 }) => ({ name, bytes: byteLength, sha256 })),
    reviewWarnings: review.warnings,
    dxf: {
      units: "mm",
      coordinateScope: "Local model coordinates",
      warnings: dxfExportScope(design).warnings,
    },
  };
  return { artifacts, manifest };
}

export async function buildSavedReviewPackage(project: SavedReviewProject, filename: string) {
  const { artifacts, manifest } = await buildSavedReviewFiles(project, filename);
  return [
    ...artifacts.map(({ name, content }) => ({ name, content })),
    { name: "groundwork-review-manifest.json", content: JSON.stringify(manifest, null, 2) + "\n" },
  ];
}

export async function encodeDrawingIssue(review: Awaited<ReturnType<typeof buildSavedReviewFiles>>): Promise<ProjectReviewIssueInput> {
  const total = review.artifacts.reduce((sum, artifact) => sum + artifact.byteLength, 0);
  if (total > REVIEW_ISSUE_MAX_BYTES) throw new Error("This PDF and DXF exceed the 2.5 MiB issue limit. Reduce the sheet set and prepare it again.");
  const artifacts = await Promise.all(review.artifacts.map(async ({ kind, name, content, sha256 }) => {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(await content.arrayBuffer());
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    }
    return { kind, name, sha256, base64: btoa(chunks.join("")) };
  }));
  const warnings = Array.from(new Set([...review.manifest.reviewWarnings, ...review.manifest.dxf.warnings]));
  return { artifacts, warnings };
}

export async function buildRetainedIssueArchive(
  issue: ProjectReviewIssue,
  decisions: ProjectShareDecision[],
  load: (kind: ReviewIssueArtifact["kind"] | "manifest") => Promise<Blob>,
) {
  const files = [
    ...issue.artifacts,
    { name: "groundwork-issue-manifest.json", kind: "manifest" as const, sha256: issue.manifestSha256, byteLength: undefined },
  ];
  const entries = await Promise.all(files.map(async file => {
    const content = await load(file.kind);
    if ((file.byteLength !== undefined && content.size !== file.byteLength) || await sha256Hex(await content.arrayBuffer()) !== file.sha256) {
      throw new Error(`The saved checksum does not match ${file.name}. Refresh history and try again.`);
    }
    return { name: file.name, content };
  }));
  return [
    ...entries,
    { name: "groundwork-issue-decisions.json", content: JSON.stringify({ manifestSha256: issue.manifestSha256, decisions: decisions.filter(decision => decision.manifestSha256 === issue.manifestSha256) }, null, 2) + "\n" },
  ];
}
