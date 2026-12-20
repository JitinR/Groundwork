import { randomBytes } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { db, now, withTransaction } from "./db.js";
import { sha256Hex } from "./crypto.js";
import { asyncHandler, requireSession, type AuthedRequest } from "./security.js";

const ttl = 7200;
const target = 40;
const current = "trial.watch.current";
const membership = "trial.watch.member.";
const group = z.string().regex(/^[a-f0-9]{32}$/);
const signal = z.object({ group, event: z.enum(["join", "visible", "edit"]) }).strict();
const prefix = (id: string) => membership + sha256Hex(id) + ".";
type Run = { value: string; updated_at: number };
type Pulse = { seen: number; edit: number; since: number };
type Member = Pulse & { user: string; valid: boolean; fresh: boolean };

export function advancePulse(previous: Pulse, event: "join" | "visible" | "edit", time: number): Pulse {
  if (event === "join") return previous;
  const edit = event === "edit" ? time : previous.edit;
  const uninterrupted = previous.seen >= time - 90 && previous.edit >= time - 120;
  const since = edit < time - 120 ? 0 : (uninterrupted && previous.since ? previous.since : time);
  return { seen: time, edit, since };
}

export function countMembers(members: Member[], time: number) {
  const joined = new Set<string>(), signedIn = new Set<string>(), fresh = new Set<string>();
  const visible = new Set<string>(), edited = new Set<string>(), activeEditors = new Set<string>(), working = new Map<string, number>();
  for (const m of members) {
    joined.add(m.user);
    if (m.edit) edited.add(m.user);
    if (!m.valid) continue;
    signedIn.add(m.user);
    if (m.fresh) fresh.add(m.user);
    if (!m.seen || m.seen < time - 90) continue;
    visible.add(m.user);
    if (!m.since || m.edit < time - 120) continue;
    activeEditors.add(m.user);
    if (!m.fresh) continue;
    working.set(m.user, Math.max(working.get(m.user) ?? 0, Math.max(0, time - m.since)));
  }
  // The 40th longest current streak prevents substituting different accounts over time.
  const sustained = Array.from(working.values()).sort((a,b) => b-a)[target-1] ?? 0;
  return { joined: joined.size, signedIn: signedIn.size, fresh: fresh.size, visible: visible.size,
    edited: edited.size, activeEditors: activeEditors.size, working: working.size, sustained, departed: joined.size - signedIn.size };
}

async function active(time: number) {
  const run = await db.prepare("SELECT value,updated_at FROM operational_state WHERE key=?").get(current) as Run | undefined;
  return run && run.updated_at + ttl > time ? run : undefined;
}
async function clearRun() {
  await db.prepare("DELETE FROM operational_state WHERE key=? OR key LIKE ?").run(current, membership + "%");
}
const available: RequestHandler = asyncHandler(async (req: AuthedRequest, res, next) => {
  res.set("Cache-Control", "private, no-store");
  const digest = process.env.GROUNDWORK_TRIAL_MONITOR_OWNER_SHA256;
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) { res.sendStatus(404); return; }
  const account = await db.prepare("SELECT email FROM users WHERE id=? AND email_verified=1")
    .get(req.user!.id) as {email:string} | undefined;
  if (!account) { res.sendStatus(403); return; }
  res.locals.host = sha256Hex(account.email.trim().toLowerCase()) === digest;
  next();
});
const host: RequestHandler = (_req, res, next) => {
  if (res.locals.host !== true) { res.status(403).json({ error: "Facilitator access required" }); return; }
  next();
};

const monitor = Router();
monitor.use(requireSession, available);
monitor.post("/start", host, asyncHandler(async (_req, res) => {
  const created = await withTransaction(async () => {
    const time = now();
    if (await active(time)) return false;
    await clearRun();
    await db.prepare("INSERT INTO operational_state(key,value,updated_at) VALUES(?,?,?)")
      .run(current, randomBytes(16).toString("hex"), time);
    return true;
  });
  res.status(created ? 201 : 409).json({ created });
}));
monitor.post("/end", host, asyncHandler(async (req, res) => {
  const id = group.safeParse(req.body?.group);
  const closed = await withTransaction(async () => {
    if (!id.success || (await active(now()))?.value !== id.data) return false;
    await clearRun();
    return true;
  });
  res.status(closed ? 200 : 409).json({ closed });
}));
monitor.post("/pulse", asyncHandler(async (req: AuthedRequest, res) => {
  const input = signal.safeParse(req.body);
  if (!input.success) { res.status(400).json({ error: "Invalid group signal" }); return; }
  if (res.locals.host) { res.status(403).json({ error: "Use a participant account" }); return; }
  const { group: id, event } = input.data;
  const accepted = await withTransaction(async () => {
    const time = now();
    if ((await active(time))?.value !== id) return false;
    const key = prefix(id) + req.session!.id;
    const prior = await db.prepare("SELECT value FROM operational_state WHERE key=?").get(key) as { value: string } | undefined;
    if (!prior && event !== "join") return false;
    const previous: Pulse = prior ? JSON.parse(prior.value) : { seen: 0, edit: 0, since: 0 };
    const state = advancePulse(previous, event, time);
    await db.prepare("INSERT INTO operational_state(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
      .run(key, JSON.stringify(state), time);
    return true;
  });
  res.status(accepted ? 200 : 410).json({ accepted });
}));

monitor.get("/summary", host, asyncHandler(async (_req, res) => {
  const summary = await withTransaction(async () => {
    const time = now(), run = await active(time);
    if (!run) return { time, run: null };
    const rows = await db.prepare(`SELECT s.user_id,s.created_at,s.expires_at,s.status,s.revoked_at,
      s.credential_version,u.credential_version AS version,u.email_verified,m.value
      FROM operational_state m JOIN sessions s ON m.key=(? || s.id)
      JOIN users u ON u.id=s.user_id WHERE m.key LIKE ?`)
      .all(prefix(run.value), prefix(run.value) + "%") as Array<{
        user_id:string;created_at:number;expires_at:number;status:string;revoked_at:number|null;
        credential_version:number;version:number;email_verified:number;value:string;
      }>;
    const counts = countMembers(rows.map(row => ({
      ...JSON.parse(row.value), user: row.user_id, fresh: row.created_at >= run.updated_at,
      valid: row.status === "active" && row.revoked_at === null && row.expires_at > time
        && row.credential_version === row.version && row.email_verified === 1,
    })), time);
    const failures = await db.prepare(`SELECT COUNT(CASE WHEN status=429 THEN 1 END) AS throttles,
      COUNT(CASE WHEN status>=500 THEN 1 END) AS errors FROM runtime_traces WHERE created_at>=?`)
      .get(run.updated_at) as { throttles: number; errors: number };
    const mail = await db.prepare("SELECT COUNT(*) AS failures FROM audit_logs WHERE created_at>=? AND action='auth.otp_delivery_failed'")
      .get(run.updated_at) as { failures: number };
    return { time, run: { group: run.value, start: run.updated_at, expires: run.updated_at + ttl, target,
      ...counts, ...failures, mailFailures: mail.failures } };
  });
  res.json(summary);
}));
export default monitor;
