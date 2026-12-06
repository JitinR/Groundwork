import { routeParam } from "../routeParams.js";
import { asyncHandler, resolveSession } from "../security.js";
import { Router, type Request } from "express";
import { z } from "zod";
import { decryptAesGcm, deriveVaultKey, sha256Hex } from "../crypto.js";
import { MASTER_KEY, PREVIOUS_MASTER_KEY } from "../config.js";
import { db, now, withTransaction } from "../db.js";
import { isReviewableSavedDesign } from "../projectShareSnapshot.js";
import { getProjectAccess } from "../projectAccess.js";
import { organizationAudit, organizationCanWrite } from "../organization.js";
import { logAudit } from "../audit.js";
import { shareDecisionRecord, type ShareDecisionRow } from "../projectShareDecisions.js";
import { openPinnedReview, reviewDownloadKindSchema, reviewManifestHashSchema, type ReviewIssueRow } from "../projectReviewIssue.js";
import { sendReviewDownload, verifyReviewFiles } from "../projectReviewDownloads.js";

const router = Router();
const vaultKey = deriveVaultKey(MASTER_KEY);
const previousVaultKey = PREVIOUS_MASTER_KEY ? deriveVaultKey(PREVIOUS_MASTER_KEY) : null;

function decryptForUser(payloadJson: string, userId: string): string {
  const payload = JSON.parse(payloadJson) as { iv?: string; tag?: string; data?: string };
  if (!payload.iv || !payload.tag || !payload.data) return payloadJson;
  const aad = `groundwork:project:${userId}`;
  try {
    return decryptAesGcm(payload as { iv: string; tag: string; data: string }, vaultKey, aad);
  } catch (error) {
    if (!previousVaultKey) throw error;
    return decryptAesGcm(payload as { iv: string; tag: string; data: string }, previousVaultKey, aad);
  }
}

const unavailableLink = { error: "Share link is invalid or expired" };

async function activeReviewer(req: Request) {
  const session = await resolveSession(req);
  if (!session || session.status !== "active") {
    return { ok: false, status: 401, body: { error: "Sign in to review this revision.", code: "REVIEW_SIGN_IN_REQUIRED" } } as const;
  }
  const expectedAccount = req.get("X-Groundwork-Account");
  if (expectedAccount !== undefined && expectedAccount !== session.user_id) {
    return { ok: false, status: 409, body: { error: "The signed-in account changed. Reload this review.", code: "ACCOUNT_CHANGED" } } as const;
  }
  return { ok: true, actorId: session.user_id } as const;
}

/* Personal viewing uses the expiring token. Organization viewing also checks current membership. */
router.get("/:token", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.set("X-Content-Type-Options", "nosniff");
  const row = (await db.prepare(
    `SELECT l.id, l.project_id, l.user_id, l.organization_id, l.expires_at, l.pinned_revision, l.pinned_project, i.manifest_sha256, i.manifest_json,
       p.name, p.project_type, CASE WHEN l.pinned_revision IS NULL THEN p.design_data END AS design_data,
       p.width_mm, p.depth_mm, p.revision, p.created_at, p.updated_at, p.photo_file_id
     FROM project_share_links l JOIN projects p ON p.id = l.project_id AND p.user_id = l.user_id
     LEFT JOIN project_share_issues i ON i.link_id=l.id
     WHERE l.token_hash = ? AND l.revoked_at IS NULL AND l.organization_id IS NOT DISTINCT FROM p.organization_id`,
  ).get(sha256Hex(routeParam(req, "token")))) as ({
    id: string; project_id: string; user_id: string; organization_id: string | null; expires_at: number;
    pinned_revision: number | null; pinned_project: string | null; name: string; project_type: string;
     design_data: string | null; width_mm: number; depth_mm: number; revision: number; created_at: number; updated_at: number; photo_file_id: string | null;
  } & ReviewIssueRow) | undefined;
  if (!row || row.expires_at <= now()) {
    res.status(404).json(unavailableLink);
    return;
  }
  const organizationId = row.organization_id ?? undefined;
  if (organizationId) {
    const reviewer = await activeReviewer(req);
    if (!reviewer.ok) { res.status(reviewer.status).json(reviewer.body); return; }
    const access = await getProjectAccess(row.project_id, reviewer.actorId);
    if (access?.organizationId !== organizationId) { res.status(404).json(unavailableLink); return; }
  }
  let design: unknown = null;
  try {
    if (row.pinned_revision !== null || row.pinned_project !== null) {
      if (row.pinned_revision === null || row.pinned_project === null) throw new Error("Incomplete shared snapshot");
      const { snapshot, issue } = openPinnedReview(row.pinned_project, row, {
        projectId: row.project_id, linkId: row.id, revision: row.pinned_revision, organizationId,
      });
      if (organizationId && !issue) throw new Error("Incomplete organization issue");
      res.json({ ...snapshot, id: row.project_id, readOnly: true, expiresAt: row.expires_at, revision: row.pinned_revision, pinnedRevision: row.pinned_revision,
        scope: organizationId ? "organization" : "personal", reviewable: isReviewableSavedDesign(snapshot.design, snapshot.projectType), ...(issue ? { issue } : {}) });
      return;
    }
    if (row.design_data) design = JSON.parse(decryptForUser(row.design_data, row.user_id));
  } catch {
    res.status(422).json({ error: "Shared design data is unreadable" });
    return;
  }
  res.json({ id: row.project_id, name: row.name, projectType: row.project_type, widthMm: row.width_mm, depthMm: row.depth_mm, design, readOnly: true, expiresAt: row.expires_at, revision: row.revision, pinnedRevision: null, scope: "personal", createdAt: row.created_at, updatedAt: row.updated_at, hasPhoto: Boolean(row.photo_file_id) });
}));

const decisionSchema = z.object({
  decision: z.enum(["approved", "changes_requested"]),
  revision: z.number().int().nonnegative(),
  manifestSha256: reviewManifestHashSchema.optional(),
}).strict();

async function reviewAccess(req: Request) {
  const reviewer = await activeReviewer(req);
  if (!reviewer.ok) return reviewer;
  const { actorId } = reviewer;
  const link = await db.prepare(`SELECT l.id, l.project_id, l.organization_id, l.pinned_revision, l.pinned_project, l.expires_at, i.manifest_sha256, i.manifest_json
    FROM project_share_links l JOIN projects p ON p.id=l.project_id AND p.user_id=l.user_id
    LEFT JOIN project_share_issues i ON i.link_id=l.id
    WHERE l.token_hash=? AND l.revoked_at IS NULL AND l.organization_id IS NOT DISTINCT FROM p.organization_id`)
    .get(sha256Hex(routeParam(req, "token"))) as ({
      id: string; project_id: string; organization_id: string | null; pinned_revision: number | null; pinned_project: string | null; expires_at: number;
    } & ReviewIssueRow) | undefined;
  if (!link || link.expires_at <= now()) return { ok: false, status: 404, body: unavailableLink } as const;
  const organizationId = link.organization_id ?? undefined;
  const access = await getProjectAccess(link.project_id, actorId);
  if (organizationId && access?.organizationId !== organizationId) return { ok: false, status: 404, body: unavailableLink } as const;
  if (!access || access.organizationId !== organizationId) return { ok: false, status: 403, body: { error: "Only current project members can review this revision." } } as const;
  if (link.pinned_revision === null || !link.pinned_project) return { ok: false, status: 409, body: { error: "Ask the owner for a revision-pinned review link.", code: "PINNED_REVIEW_REQUIRED" } } as const;
  const identity = { projectId: link.project_id, linkId: link.id, revision: link.pinned_revision, organizationId };
  try {
    const { snapshot, issue } = openPinnedReview(link.pinned_project, link, identity);
    if (organizationId && !issue) throw new Error("Incomplete organization issue");
    if (!isReviewableSavedDesign(snapshot.design, snapshot.projectType)) return { ok: false, status: 409, body: { error: "This revision has no previewable design. Ask the owner for a new review link.", code: "REVIEW_DESIGN_REQUIRED" } } as const;
    return { ok: true, actorId, ...identity, expiresAt: link.expires_at, issue } as const;
  } catch {
    return { ok: false, status: 422, body: { error: "Shared design data is unreadable." } } as const;
  }
}

async function storedDecision(linkId: string, actorId: string) {
  return await db.prepare(`SELECT actor_id, actor_name, revision, decision, decided_at, manifest_sha256
    FROM project_share_decisions WHERE link_id=? AND actor_id=?`).get(linkId, actorId) as ShareDecisionRow | undefined;
}

router.get("/:token/decision", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const access = await reviewAccess(req);
  if (!access.ok) { res.status(access.status).json(access.body); return; }
  const row = await storedDecision(access.linkId, access.actorId);
  res.json({ revision: access.revision, decision: row ? shareDecisionRecord(row) : null,
    ...(access.issue ? { manifestSha256: access.issue.manifestSha256 } : {}) });
}));

router.post("/:token/decision", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a decision for a saved revision." }); return; }
  const result = await withTransaction(async () => {
    const access = await reviewAccess(req);
    if (!access.ok) return access;
    if (access.revision !== parsed.data.revision) return { status: 409, body: { error: "The selected revision differs from this review link. Reload the shared design.", code: "REVIEW_REVISION_MISMATCH" } };
    if (access.issue?.manifestSha256 !== parsed.data.manifestSha256) {
      return { status: 409, body: { error: "The selected files differ from this issue. Reload the review link.", code: "REVIEW_ISSUE_MISMATCH" } };
    }
    const existing = await storedDecision(access.linkId, access.actorId);
    if (existing) {
      const record = shareDecisionRecord(existing);
      if (record.decision !== parsed.data.decision) return { status: 409, body: { error: "Your decision for this review link is already recorded.", code: "REVIEW_DECISION_EXISTS" } };
      return { status: 200, body: { decision: record } };
    }
    if (access.organizationId && !await organizationCanWrite(access.organizationId)) {
      return { status: 403, body: { error: "Organization is currently read-only." } };
    }
    if (access.issue && !await verifyReviewFiles(access, access.issue)) {
      return { status: 422, body: { error: "The issued files could not be verified. Ask the owner to check this issue.", code: "REVIEW_ARTIFACT_UNREADABLE" } };
    }
    const actor = await db.prepare("SELECT username FROM users WHERE id=?").get(access.actorId) as { username: string | null } | undefined;
    if (!actor) return { status: 401, body: { error: "Sign in to review this revision." } };
    const decidedAt = now();
    if (access.expiresAt <= decidedAt) return { status: 404, body: { error: "Share link is invalid or expired." } };
    const record: ShareDecisionRow = {
      actor_id: access.actorId, actor_name: actor.username || `Reviewer ${access.actorId.slice(0, 12)}`, revision: access.revision,
      decision: parsed.data.decision, decided_at: decidedAt, manifest_sha256: access.issue?.manifestSha256 ?? null,
    };
    const inserted = await db.prepare(`INSERT INTO project_share_decisions (link_id, actor_id, actor_name, revision, decision, decided_at, manifest_sha256)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (
        SELECT 1 FROM project_share_links l JOIN projects p ON p.id=l.project_id AND p.user_id=l.user_id
        WHERE l.id=? AND l.revoked_at IS NULL AND l.expires_at>? AND l.organization_id IS NOT DISTINCT FROM p.organization_id
        AND ((l.organization_id IS NULL AND (p.user_id=? OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=? AND m.role IN ('editor','viewer'))))
          OR (l.organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM organization_members m WHERE m.organization_id=l.organization_id AND m.user_id=?)))
      )`).run(access.linkId, record.actor_id, record.actor_name, record.revision, record.decision, record.decided_at, record.manifest_sha256,
        access.linkId, decidedAt, access.actorId, access.actorId, access.actorId);
    if (!inserted.changes) return { status: 409, body: { error: "Review access changed before the decision could be recorded. Reload the review link.", code: "REVIEW_ACCESS_CHANGED" } };
    const details = { projectId: access.projectId, linkId: access.linkId, revision: record.revision, decision: record.decision,
      ...(record.manifest_sha256 ? { manifestSha256: record.manifest_sha256 } : {}) };
    await logAudit(access.actorId, "project.share_decision_recorded", details, req);
    if (access.organizationId) await organizationAudit(access.organizationId, access.actorId, "project.share_decision_recorded", details);
    return { status: 201, body: { decision: shareDecisionRecord(record) } };
  });
  res.status(result.status).json(result.body);
}));

router.get("/:token/artifacts/:kind", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.set("X-Content-Type-Options", "nosniff");
  const kind = reviewDownloadKindSchema.safeParse(routeParam(req, "kind"));
  if (!kind.success) { res.status(404).json({ error: "Issued review artifact not found." }); return; }
  const access = await reviewAccess(req);
  if (!access.ok) { res.status(access.status).json(access.body); return; }
  if (!access.issue) { res.status(404).json({ error: "Issued review artifact not found." }); return; }
  await sendReviewDownload(res, access, access.issue, kind.data);
}));

export default router;

