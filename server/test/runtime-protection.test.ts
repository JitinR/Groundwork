import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dotenv from "dotenv";
import type { Request, Response } from "express";
import { writeSse } from "../src/sse.js";
dotenv.config = () => ({ parsed: {} });
const directory = mkdtempSync(join(tmpdir(), "groundwork-runtime-protection-"));
Object.assign(process.env, { NODE_ENV: "test", DATABASE_PROVIDER: "sqlite", DATABASE_URL: "", SUPABASE_DB_URL: "", GROUNDWORK_DATA_DIR: directory, DB_PATH: "", MASTER_KEY: Buffer.alloc(32, 48).toString("base64") });
const { sharedRateLimiter, rateLimitIdentity } = await import("../src/sharedRateLimit.js");
const { db } = await import("../src/db.js");
after(async () => { await db.close(); rmSync(directory, { recursive: true, force: true }); });
test("IPv6 privacy addresses and equivalent IPv4 encodings cannot reset their budget", () => {
  assert.equal(rateLimitIdentity("2001:db8:1234:ab12::1"), rateLimitIdentity("2001:0db8:1234:abfe:ffff:1:2:3"));
  assert.notEqual(rateLimitIdentity("2001:db8:1234:ab12::1"), rateLimitIdentity("2001:db8:1234:ac12::1"));
  assert.equal(rateLimitIdentity("::ffff:192.0.2.4"), "192.0.2.4");
  assert.equal(rateLimitIdentity("0:0:0:0:0:ffff:c000:204"), "192.0.2.4");
  assert.equal(rateLimitIdentity("::1"), "0:0:0:0::/56");
});
test("separate limiter instances share atomic counters and preserve privacy", async () => {
  let time = 50_000;
  const options = { namespace: "test", limit: 10, windowMs: 60_000, message: "slow", clock: () => time };
  const first = sharedRateLimiter(options), second = sharedRateLimiter(options);
  const calls = Array.from({ length: 25 }, (_, i) => new Promise<number>((resolve) => {
    let status = 200;
    const response = { setHeader() {}, status(value: number) { status = value; return this; }, json() { resolve(status); } };
    void (i % 2 ? first : second)({ ip: "203.0.113.4", socket: {} } as Request, response as unknown as Response, () => resolve(status));
  }));
  const statuses = await Promise.all(calls);
  assert.equal(statuses.filter((value) => value === 200).length, 10);
  assert.equal(statuses.filter((value) => value === 429).length, 15);
  const rows = await db.prepare("SELECT bucket_key,hits FROM runtime_rate_windows").all();
  assert.equal(rows.length, 1); assert.equal((rows[0] as { hits: number }).hits, 25);
  assert.doesNotMatch(JSON.stringify(rows), /203\.0\.113\.4/);
  time = 120_000;
  await new Promise<void>((resolve) => { void first({ ip: "203.0.113.4", socket: {} } as Request, { setHeader() {}, status() { throw new Error("Unexpected denial"); } } as unknown as Response, () => resolve()); });
});
test("slow SSE consumers close after one bounded frame and reconnect for replay", () => {
  let ended = false; const frames: string[] = [];
  const response = { destroyed: false, writableEnded: false, writableLength: 0, write(frame: unknown) { frames.push(String(frame)); return false; }, end() { ended = true; } };
  assert.equal(writeSse(response as unknown as Response, "collaboration", { revision: 2 }, 7), false);
  assert.equal(ended, true); assert.equal(frames.length, 1); assert.match(frames[0], /^id: 7\nevent: collaboration\n/);
  ended = false; frames.length = 0; response.writableLength = 128 * 1024 + 1;
  assert.equal(writeSse(response as unknown as Response, "presence", {}), false);
  assert.equal(ended, true); assert.equal(frames.length, 0);
  response.writableLength = 0; ended = false;
  assert.equal(writeSse(response as unknown as Response, "presence", { value: "x".repeat(65_536) }), false);
  assert.equal(ended, true); assert.equal(frames.length, 0);
});

test("trial rate limits share the network only for public traffic and reserve logout", async () => {
  const { trialApiLimiter, createSession } = await import("../src/security.js");
  const { COOKIE_SESSION } = await import("../src/config.js");
  const original = Date.now;
  Date.now = () => 1800000000000;
  try {
    async function login(id: string, pending = false) {
      let sid = "";
      const res = { cookie(name: string, value: string) { if (name === COOKIE_SESSION) sid = value; } };
      const { sessionId } = await createSession(res as unknown as Response, id, { isPending: pending });
      assert.ok(sid);
      return { sid, sessionId };
    }
    for (const id of ["alice", "bruno"]) await db.prepare(`INSERT INTO users
      (id,email,password_salt,password_hash,password_changed_at,created_at,updated_at)
      VALUES (?,?,'fixture','fixture',1,1,1)`).run(id, id + "@example.invalid");
    const a = await login("alice"), second = await login("alice"), b = await login("bruno");
    const pending = await login("bruno", true);
    async function call(sid: string, path = "/projects", method = "GET", ip = "192.0.2.1") {
      let status = 0;
      const req = { method, path, ip, cookies: { [COOKIE_SESSION]: sid }, headers: { "x-groundwork-account": sid } };
      const res = { setHeader() {}, status(code: number) { status = code; return this; }, json() {} };
      await trialApiLimiter(req as unknown as Request, res as unknown as Response, () => { status = 200; });
      return status;
    }
    for (let i = 0; i < 300; i++) assert.equal(await call(a.sid), 200);
    assert.equal(await call(second.sid, "/projects", "GET", "192.0.2.2"), 429);
    assert.equal(await call(b.sid), 200);
    assert.equal(await call(a.sid, "/auth/logout", "POST"), 200);
    for (let i = 0; i < 300; i++) assert.equal(await call("invalid-" + i), 200);
    assert.equal(await call(pending.sid), 429);
    await db.prepare("UPDATE sessions SET revoked_at=1 WHERE id=?").run(b.sessionId);
    assert.equal(await call(b.sid), 429);
    assert.equal(await call("", "/auth/me"), 200);
    for (let i = 0; i < 300; i++) assert.equal(await call("", "/auth/otp/request", "POST"), 200);
    assert.equal(await call(a.sid, "/auth/signup", "POST"), 429);
    assert.equal(await call("", "/auth/otp/verify", "POST"), 200);
  } finally { Date.now = original; }
});

test("trial evidence requires 40 distinct, fresh, authenticated, continuously editing accounts", async () => {
  const { advancePulse, countMembers } = await import("../src/trialMonitor.js");
  const start = 10000;
  const empty = {seen:0,edit:0,since:0};
  const members = Array.from({length:40},(_,index) => ({
    ...advancePulse(empty,"edit",start), valid:true, fresh:true, user:String(index)
  }));
  assert.equal(countMembers([...members, ...members],start).working,40);
  const mixed = members.map((member,i)=>({...member,fresh:i%2===0}));
  const snapshot = countMembers([...mixed,...mixed], start);
  assert.equal(snapshot.activeEditors,40);
  assert.equal(snapshot.working,20);
  assert.equal(snapshot.sustained,0);
  assert.equal(countMembers(members,start+91).activeEditors,0);
  assert.equal(countMembers(members,start+91).working,0);
  assert.equal(countMembers(members.map(m=>({...m,fresh:false})),start).working,0);
  assert.equal(countMembers(members.map(m=>({...m,valid:false})),start).signedIn,0);
  assert.equal(countMembers(members.map(m=>({...m,seen:start+121})),start+121).working,0);
  for (let second=30;second<=1800;second+=30) {
    for (const m of members) Object.assign(m,advancePulse(m,second%90 ? "visible" : "edit",start+second));
  }
  assert.equal(countMembers(members,start+1800).sustained,1800);
  Object.assign(members[0],advancePulse(members[0],"edit",start+1900));
  assert.equal(members[0].since,start+1900);
  assert.equal(countMembers(members,start+1900).sustained,0);
  assert.equal(countMembers(members.slice(1),start+1800).sustained,0);
});
