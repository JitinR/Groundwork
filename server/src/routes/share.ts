import { routeParam } from "../routeParams.js";
import { asyncHandler, resolveSession } from "../security.js";
import { Router, type Request } from "express";
import { z } from "zod";
import { decryptAesGcm, deriveVaultKey, sha256Hex } from "../crypto.js";
import { MASTER_KEY, PREVIOUS_MASTER_KEY } from "../config.js";
import { db, now, withTransaction } from "../db.js";
import { hasSavedReviewDesign, openShareSnapshot } from "../projectShareSnapshot.js";
import { getProjectAccess } from "../projectAccess.js";
import { logAudit } from "../audit.js";
import { shareDecisionRecord, type ShareDecisionRow } from "../projectShareDecisions.js";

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

/* Public by design: the random, expiring token is the read-only capability. */
router.get("/:token", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.set("X-Content-Type-Options", "nosniff");
  const row = (await db.prepare(
    `SELECT l.id, l.project_id, l.user_id, l.expires_at, l.pinned_revision, l.pinned_project,
       p.name, p.project_type, CASE WHEN l.pinned_revision IS NULL THEN p.design_data END AS design_data,
       p.width_mm, p.depth_mm, p.revision, p.created_at, p.updated_at, p.photo_file_id
     FROM project_share_links l JOIN projects p ON p.id = l.project_id AND p.user_id = l.user_id
     WHERE l.token_hash = ? AND l.revoked_at IS NULL AND p.organization_id IS NULL`,
  ).get(sha256Hex(routeParam(req, "token")))) as {
    id: string; project_id: string; user_id: string; expires_at: number;
    pinned_revision: number | null; pinned_project: string | null; name: string; project_type: string;
     design_data: string | null; width_mm: number; depth_mm: number; revision: number; created_at: number; updated_at: number; photo_file_id: string | null;
  } | undefined;
  if (!row || row.expires_at <= now()) {
    res.status(404).json({ error: "Share link is invalid or expired" });
    return;
  }
  let design: unknown = null;
  try {
    if (row.pinned_revision !== null || row.pinned_project !== null) {
      if (row.pinned_revision === null || row.pinned_project === null) throw new Error("Incomplete shared snapshot");
      const snapshot = openShareSnapshot(row.pinned_project, {
        projectId: row.project_id, linkId: row.id, revision: row.pinned_revision,
      });
      res.json({ ...snapshot, id: row.project_id, readOnly: true, expiresAt: row.expires_at, revision: row.pinned_revision, pinnedRevision: row.pinned_revision });
      return;
    }
    if (row.design_data) design = JSON.parse(decryptForUser(row.design_data, row.user_id));
  } catch {
    res.status(422).json({ error: "Shared design data is unreadable" });
    return;
  }
  res.json({ id: row.project_id, name: row.name, projectType: row.project_type, widthMm: row.width_mm, depthMm: row.depth_mm, design, readOnly: true, expiresAt: row.expires_at, revision: row.revision, pinnedRevision: null, createdAt: row.created_at, updatedAt: row.updated_at, hasPhoto: Boolean(row.photo_file_id) });
}));

const decisionSchema = z.object({
  decision: z.enum(["approved", "changes_requested"]),
  revision: z.number().int().nonnegative(),
}).strict();

async function reviewAccess(req: Request) {
  const session = await resolveSession(req);
  if (!session || session.status !== "active") return { ok: false, status: 401, body: { error: "Sign in to review this revision." } } as const;
  const actorId = session.user_id;
  const expectedAccount = req.get("X-Groundwork-Account");
  if (expectedAccount !== undefined && expectedAccount !== actorId) return { ok: false, status: 409, body: { error: "The signed-in account changed. Reload this review.", code: "ACCOUNT_CHANGED" } } as const;
  const link = await db.prepare(`SELECT l.id, l.project_id, l.pinned_revision, l.pinned_project, l.expires_at
    FROM project_share_links l JOIN projects p ON p.id=l.project_id AND p.user_id=l.user_id
    WHERE l.token_hash=? AND l.revoked_at IS NULL AND p.organization_id IS NULL`)
    .get(sha256Hex(routeParam(req, "token"))) as {
      id: string; project_id: string; pinned_revision: number | null; pinned_project: string | null; expires_at: number;
    } | undefined;
  if (!link || link.expires_at <= now()) return { ok: false, status: 404, body: { error: "Share link is invalid or expired." } } as const;
  const access = await getProjectAccess(link.project_id, actorId);
  if (!access || access.organizationId) return { ok: false, status: 403, body: { error: "Only current project members can record a review decision." } } as const;
  if (link.pinned_revision === null || !link.pinned_project) return { ok: false, status: 409, body: { error: "Ask the owner for a revision-pinned review link.", code: "PINNED_REVIEW_REQUIRED" } } as const;
  try {
    const snapshot = openShareSnapshot(link.pinned_project, { projectId: link.project_id, linkId: link.id, revision: link.pinned_revision });
    if (!hasSavedReviewDesign(snapshot?.design)) return { ok: false, status: 409, body: { error: "This revision has no saved design. Ask the owner for a new review link.", code: "REVIEW_DESIGN_REQUIRED" } } as const;
  } catch {
    return { ok: false, status: 422, body: { error: "Shared design data is unreadable." } } as const;
  }
  return { ok: true, actorId, linkId: link.id, projectId: link.project_id, revision: link.pinned_revision, expiresAt: link.expires_at } as const;
}

async function storedDecision(linkId: string, actorId: string) {
  return await db.prepare(`SELECT actor_id, actor_name, revision, decision, decided_at
    FROM project_share_decisions WHERE link_id=? AND actor_id=?`).get(linkId, actorId) as ShareDecisionRow | undefined;
}

router.get("/:token/decision", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const access = await reviewAccess(req);
  if (!access.ok) { res.status(access.status).json(access.body); return; }
  const row = await storedDecision(access.linkId, access.actorId);
  res.json({ revision: access.revision, decision: row ? shareDecisionRecord(row) : null });
}));

router.post("/:token/decision", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a decision for a saved revision." }); return; }
  const result = await withTransaction(async () => {
    const access = await reviewAccess(req);
    if (!access.ok) return access;
    if (access.revision !== parsed.data.revision) return { status: 409, body: { error: "The selected revision differs from this review link. Reload the shared design.", code: "REVIEW_REVISION_MISMATCH" } };
    const existing = await storedDecision(access.linkId, access.actorId);
    if (existing) {
      const record = shareDecisionRecord(existing);
      if (record.decision !== parsed.data.decision) return { status: 409, body: { error: "Your decision for this review link is already recorded.", code: "REVIEW_DECISION_EXISTS" } };
      return { status: 200, body: { decision: record } };
    }
    const actor = await db.prepare("SELECT username FROM users WHERE id=?").get(access.actorId) as { username: string | null } | undefined;
    if (!actor) return { status: 401, body: { error: "Sign in to review this revision." } };
    const decidedAt = now();
    if (access.expiresAt <= decidedAt) return { status: 404, body: { error: "Share link is invalid or expired." } };
    const record: ShareDecisionRow = {
      actor_id: access.actorId, actor_name: actor.username || `Reviewer ${access.actorId.slice(0, 12)}`, revision: access.revision,
      decision: parsed.data.decision, decided_at: decidedAt,
    };
    await db.prepare(`INSERT INTO project_share_decisions (link_id, actor_id, actor_name, revision, decision, decided_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(access.linkId, record.actor_id, record.actor_name, record.revision, record.decision, record.decided_at);
    await logAudit(access.actorId, "project.share_decision_recorded", { projectId: access.projectId, linkId: access.linkId, revision: record.revision, decision: record.decision }, req);
    return { status: 201, body: { decision: shareDecisionRecord(record) } };
  });
  res.status(result.status).json(result.body);
}));

export default router;

