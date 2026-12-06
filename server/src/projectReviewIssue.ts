import { z } from "zod";
import { MASTER_KEY, PREVIOUS_MASTER_KEY } from "./config.js";
import { decryptAesGcm, deriveVaultKey, encryptAesGcm, sha256Hex } from "./crypto.js";
import { openShareSnapshot, type ShareSnapshotIdentity } from "./projectShareSnapshot.js";

const vaultKey = deriveVaultKey(MASTER_KEY);
const previousVaultKey = PREVIOUS_MASTER_KEY ? deriveVaultKey(PREVIOUS_MASTER_KEY) : null;
const maxArtifactBytes = 2.5 * 1024 * 1024;
const maxBase64Length = Math.ceil(maxArtifactBytes / 3) * 4;

export const reviewArtifactKindSchema = z.enum(["pdf", "dxf"]);
export const reviewDownloadKindSchema = z.enum(["pdf", "dxf", "manifest"]);
export const reviewManifestHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const artifactNameSchema = z.string().min(5).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._-]+$/);
const warningsSchema = z.array(z.string().trim().min(1).max(1000)).max(32);
const artifactInputSchema = z.object({
  kind: reviewArtifactKindSchema,
  name: artifactNameSchema,
  base64: z.string().min(4).max(maxBase64Length),
  sha256: reviewManifestHashSchema.optional(),
}).strict();

export const reviewIssueInputSchema = z.object({
  artifacts: z.array(artifactInputSchema).length(2),
  warnings: warningsSchema.default([]),
}).strict();

const fileSchema = z.object({
  kind: reviewArtifactKindSchema,
  name: artifactNameSchema,
  byteLength: z.number().int().positive().max(maxArtifactBytes),
  sha256: reviewManifestHashSchema,
}).strict();

const manifestSchema = z.object({
  version: z.literal(1),
  projectId: z.string(),
  linkId: z.string(),
  revision: z.number().int().nonnegative(),
  organizationId: z.string().optional(),
  artifacts: z.tuple([fileSchema, fileSchema]),
  warnings: warningsSchema,
}).strict();

type ArtifactKind = z.infer<typeof reviewArtifactKindSchema>;
type ReviewIssueInput = z.input<typeof reviewIssueInputSchema>;
export interface ReviewIssue {
  manifestSha256: string;
  artifacts: z.infer<typeof manifestSchema>["artifacts"];
  warnings: string[];
}

export interface ReviewIssueRow {
  manifest_sha256: string | null;
  manifest_json: string | null;
}

function artifactContext(identity: ShareSnapshotIdentity, issue: ReviewIssue, kind: ArtifactKind): string {
  return `groundwork:review-issue:${identity.projectId}:${identity.linkId}:${identity.revision}:${issue.manifestSha256}:${kind}`;
}

function hasExpectedFormat(bytes: Buffer, kind: ArtifactKind): boolean {
  if (kind === "pdf") {
    return bytes.subarray(0, 5).toString("ascii") === "%PDF-"
      && bytes.subarray(-1024).toString("ascii").trimEnd().endsWith("%%EOF");
  }
  const lines = bytes.toString("utf8").trimEnd().split(/\r?\n/);
  if (lines.length < 10 || lines.length % 2 !== 0) return false;
  const pair = (index: number, code: string, value: string) => lines[index]?.trim() === code && lines[index + 1]?.trim() === value;
  let firstRecord = 0;
  while (lines[firstRecord]?.trim() === "999") firstRecord += 2;
  if (!pair(firstRecord, "0", "SECTION") || !pair(firstRecord + 2, "2", "HEADER") || !pair(lines.length - 2, "0", "EOF")) return false;
  for (let index = firstRecord + 4; index < lines.length - 2; index += 2) {
    if (pair(index, "0", "SECTION") && pair(index + 2, "2", "ENTITIES")) return true;
  }
  return false;
}

export function captureReviewIssue(input: ReviewIssueInput, identity: ShareSnapshotIdentity) {
  const parsed = reviewIssueInputSchema.safeParse(input);
  if (!parsed.success) return null;
  const pdf = parsed.data.artifacts.find(({ kind }) => kind === "pdf");
  const dxf = parsed.data.artifacts.find(({ kind }) => kind === "dxf");
  if (!pdf || !dxf) return null;
  const sources = [pdf, dxf] as const;
  const buffers = sources.map(({ base64 }) => Buffer.from(base64, "base64"));
  if (buffers[0].byteLength + buffers[1].byteLength > maxArtifactBytes) return null;
  const files: z.infer<typeof fileSchema>[] = [];
  for (const [index, source] of sources.entries()) {
    const buffer = buffers[index];
    const sha256 = sha256Hex(buffer);
    if (!source.name.toLowerCase().endsWith(`.${source.kind}`) || buffer.toString("base64") !== source.base64
      || !hasExpectedFormat(buffer, source.kind) || (source.sha256 && source.sha256 !== sha256)) return null;
    files.push({ kind: source.kind, name: source.name, byteLength: buffer.byteLength, sha256 });
  }
  const artifacts: ReviewIssue["artifacts"] = [files[0], files[1]];
  const warnings = parsed.data.warnings;
  const manifestJson = JSON.stringify({ version: 1, projectId: identity.projectId, linkId: identity.linkId, revision: identity.revision, organizationId: identity.organizationId, artifacts, warnings });
  const issue = { manifestSha256: sha256Hex(manifestJson), artifacts, warnings };
  return {
    issue,
    manifestJson,
    pdfEncrypted: JSON.stringify(encryptAesGcm(pdf.base64, vaultKey, artifactContext(identity, issue, "pdf"))),
    dxfEncrypted: JSON.stringify(encryptAesGcm(dxf.base64, vaultKey, artifactContext(identity, issue, "dxf"))),
  };
}

export function openReviewIssue(row: ReviewIssueRow, identity: ShareSnapshotIdentity): ReviewIssue | null {
  if (row.manifest_sha256 === null && row.manifest_json === null) return null;
  if (!row.manifest_json || sha256Hex(row.manifest_json) !== row.manifest_sha256) throw new Error("Review manifest is unreadable");
  const manifest = manifestSchema.parse(JSON.parse(row.manifest_json));
  if (manifest.projectId !== identity.projectId || manifest.linkId !== identity.linkId || manifest.revision !== identity.revision || manifest.organizationId !== identity.organizationId
    || manifest.artifacts[0].kind !== "pdf" || manifest.artifacts[1].kind !== "dxf") throw new Error("Review manifest does not match the issue");
  return { manifestSha256: row.manifest_sha256, artifacts: manifest.artifacts, warnings: manifest.warnings };
}

export function openPinnedReview(sealed: string, row: ReviewIssueRow, identity: ShareSnapshotIdentity) {
  const { issueManifestSha256, ...snapshot } = openShareSnapshot(sealed, identity);
  const issue = openReviewIssue(row, identity);
  if ((issueManifestSha256 ?? null) !== (issue?.manifestSha256 ?? null)) throw new Error("Review snapshot and manifest do not match");
  return { snapshot, issue };
}

export function openReviewArtifact(encrypted: string, identity: ShareSnapshotIdentity, issue: ReviewIssue, kind: ArtifactKind): Buffer {
  const payload = JSON.parse(encrypted) as Parameters<typeof decryptAesGcm>[0];
  const context = artifactContext(identity, issue, kind);
  let decoded: string;
  try {
    decoded = decryptAesGcm(payload, vaultKey, context);
  } catch (error) {
    if (!previousVaultKey) throw error;
    decoded = decryptAesGcm(payload, previousVaultKey, context);
  }
  const artifact = issue.artifacts[kind === "pdf" ? 0 : 1];
  const bytes = Buffer.from(decoded, "base64");
  if (bytes.byteLength !== artifact.byteLength || sha256Hex(bytes) !== artifact.sha256) throw new Error("Review artifact does not match the issue");
  return bytes;
}
