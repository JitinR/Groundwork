// Run after building both packages. Set GROUNDWORK_PLAYWRIGHT_MODULE to a local Playwright entry.
// Uses disposable SQLite, synthetic accounts, loopback only and the development mail adapter.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const playwrightEntry = process.env.GROUNDWORK_PLAYWRIGHT_MODULE;
if (!playwrightEntry) throw new Error('Set GROUNDWORK_PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
const evidenceFile=process.env.GROUNDWORK_REVIEW_EVIDENCE;
async function writeEvidence(path, data) {
  if (!path) return;
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, JSON.stringify({ environment: 'loopback', synthetic: true, ...data }, null, 2) + '\n');
}

const { chromium, webkit, firefox } = await import(pathToFileURL(resolve(playwrightEntry)).href);
const directory = await mkdtemp(join(tmpdir(), 'groundwork-review-browser-'));
Object.assign(process.env, {
  DATABASE_PROVIDER: 'sqlite', DATABASE_URL: '', NODE_ENV: 'development',
  GROUNDWORK_DATA_DIR: directory, HOSTING_MODE: '', VERCEL: '', BIND_HOST: '127.0.0.1',
  MASTER_KEY: randomBytes(32).toString('base64'), GROUNDWORK_DEV_OTP: '1', MAIL_PROVIDER: 'console', PAYMENTS_MODE: 'demo',
});
delete process.env.DB_PATH;
delete process.env.PREVIOUS_MASTER_KEY;
const { app } = await import('../server/dist/index.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseURL = `http://127.0.0.1:${server.address().port}`;
const results = [];

async function api(client, method, url, status, data, csrf, account) {
  const response = await client.fetch(url, { method, data, headers: csrf ? { 'X-CSRF-Token': csrf,...(account?{'X-Groundwork-Account':account}:{}) } : undefined });
  const body = await response.json();
  assert.equal(response.status(), status, `${method} ${url.split('/').at(-1)}: ${body.error ?? 'unexpected response'}`);
  return body;
}

async function createAccount(browser, role) {
  const context = await browser.newContext({ baseURL });
  const username = `QA_${role}_${randomBytes(3).toString('hex')}`;
  const email = `${username}@example.test`;
  const password = 'GroundworkLoopbackProof123';
  try {
    const signup = await api(context.request, 'POST', '/api/auth/signup', 201, { email, username, password, confirmPassword: password });
    assert.match(signup.devOtp, /^\d{6}$/);
    await api(context.request, 'POST', '/api/auth/verify-email', 200, { email, code: signup.devOtp });
    return email;
  } finally { await context.close(); }
}

try {
  const engine=[chromium,webkit,firefox].find(e=>e.name()===process.env.GROUNDWORK_REVIEW_ENGINE);
  assert.ok(engine);
  assert.ok(directory && process.env.DATABASE_PROVIDER==="sqlite" && process.env.DATABASE_URL==="");
  const { db }=await import("../server/dist/db.js");
  const browser=await engine.launch();
  try{
    for(const width of [1280,390]){
      const email=await createAccount(browser,"session");
      const ctx=await browser.newContext({baseURL,viewport:{width,height:844}});
      const page=await ctx.newPage();
      page.setDefaultTimeout(15000);
      try{
        assert.equal((await ctx.request.get("/api/projects")).status(),401);
        await page.goto("/login");
        const click=name=>page.getByRole("button",{name,exact:true}).first().click();
        await click("Email code");
        await page.getByLabel("Email or username",{exact:true}).fill(email);
        const sent=page.waitForResponse(r=>r.url()===baseURL+"/api/auth/otp/request");
        await click("Send me a code");
        const {devOtp}=await (await sent).json();
        assert.ok(/^\d{6}$/.test(devOtp));
        await page.getByLabel("6-digit code",{exact:true}).fill(devOtp);
        const verified=page.waitForResponse(r=>r.url()===baseURL+"/api/auth/otp/verify");
        await click("Sign in with code");
        const auth=await (await verified).json();
        assert.equal(auth.user?.email.toLowerCase(),email.toLowerCase());
        await page.waitForURL("**/dashboard");
        const saved=await api(ctx.request,"POST","/api/projects",201,{name:"QA access trial",projectType:"house",designData:JSON.stringify({version:1,room:{widthMm:6000,depthMm:4000,wallHeightMm:2700,wallColor:"#eeeeee",floorColor:"#aaaaaa"},furniture:[],curtains:null})},auth.csrfToken,auth.user.id);
        const path="/api/projects/"+saved.id;
        const load=async()=>{
          const [fetched]=await Promise.all([
            page.waitForResponse(r=>r.url()===baseURL+path && r.request().method()==="GET"),
            page.goto("/editor/"+saved.id)
          ]);
          assert.equal(fetched.status(),200);
          await page.getByText("QA access trial",{exact:true}).first().waitFor({state:"attached"});
          await page.getByRole("button",{name:"Toggle model explorer",exact:true}).waitFor();
          // Browser navigation may evict the response body. Cross-check the active cookie jar.
          const project=await api(ctx.request,"GET",path,200,undefined,auth.csrfToken,auth.user.id);
          assert.equal(project.revision,saved.revision);
          assert.equal(project.accountId,auth.user.id);
          return project.design;
        };
        const design=await load();
        assert.ok(design?.room);
        await page.goto("/dashboard");
        assert.deepEqual(await load(),design);
        if(width===390) await db.prepare("UPDATE sessions SET expires_at=1 WHERE user_id=?").run(auth.user.id);
        else await api(ctx.request,"POST","/api/auth/logout",200,{},auth.csrfToken);
        assert.equal((await ctx.request.get(path)).status(),401);
        results.push({engine:engine.name(),width,verified:true,reopened:true,accessDeniedAfter:width===390?"expiry":"logout"});
      } finally {await ctx.close();}
    }
  } finally {await browser.close();}
  assert.equal(results.length,2);
} finally {
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  await rm(directory,{recursive:true,force:true});
  await writeEvidence(evidenceFile,{results});
}
