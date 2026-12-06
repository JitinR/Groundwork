import type { Response } from "express";
import { sha256Hex } from "./crypto.js";
import { db } from "./db.js";
import { openReviewArtifact, type ReviewIssue } from "./projectReviewIssue.js";
import type { ShareSnapshotIdentity } from "./projectShareSnapshot.js";

export async function sendReviewDownload(res: Response, identity: ShareSnapshotIdentity, issue: ReviewIssue, kind: "pdf" | "dxf" | "manifest") {
  if (kind === "manifest") {
    const row = await db.prepare("SELECT manifest_json FROM project_share_issues WHERE link_id=? AND manifest_sha256=?")
      .get(identity.linkId, issue.manifestSha256) as { manifest_json: string } | undefined;
    if (!row) { res.status(404).json({ error: "Issued review manifest not found." }); return; }
    if (sha256Hex(row.manifest_json) !== issue.manifestSha256) {
      res.status(422).json({ error: "Issued review manifest is unreadable." }); return;
    }
    res.attachment("groundwork-review-manifest.json").type("application/json").send(row.manifest_json);
    return;
  }
  const file = issue.artifacts[kind === "pdf" ? 0 : 1];
  const row = await db.prepare(`SELECT CASE WHEN ? = 'pdf' THEN pdf_encrypted ELSE dxf_encrypted END AS payload
    FROM project_share_issues WHERE link_id=? AND manifest_sha256=?`).get(kind, identity.linkId, issue.manifestSha256) as { payload: string } | undefined;
  if (!row) { res.status(404).json({ error: "Issued review artifact not found." }); return; }
  let bytes: Buffer;
  try {
    bytes = openReviewArtifact(row.payload, identity, issue, kind);
  } catch {
    res.status(422).json({ error: "Issued review artifact is unreadable." });
    return;
  }
  res.attachment(file.name).type(kind === "pdf" ? "application/pdf" : "application/dxf").send(bytes);
}

export async function verifyReviewFiles(identity: ShareSnapshotIdentity, issue: ReviewIssue): Promise<boolean> {
  const row = await db.prepare("SELECT pdf_encrypted, dxf_encrypted FROM project_share_issues WHERE link_id=? AND manifest_sha256=?")
    .get(identity.linkId, issue.manifestSha256) as { pdf_encrypted: string; dxf_encrypted: string } | undefined;
  if (!row) return false;
  try {
    openReviewArtifact(row.pdf_encrypted, identity, issue, "pdf");
    openReviewArtifact(row.dxf_encrypted, identity, issue, "dxf");
    return true;
  } catch {
    return false;
  }
}
