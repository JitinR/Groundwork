// Run after building both packages. Set GROUNDWORK_PLAYWRIGHT_MODULE to a local Playwright entry.
// Uses disposable SQLite, synthetic accounts, loopback only and the development mail adapter.
import assert from 'node:assert/strict';
import { requireStudioLogin, signInToStudio } from './studio-login.mjs';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

const { chromium, webkit } = await import(pathToFileURL(resolve(playwrightEntry)).href);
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

import {roomStudioFlow} from "./room-studio-flow.mjs";
try {
  for (const engine of [chromium,webkit]){
    if (process.env.GROUNDWORK_REVIEW_ENGINE && process.env.GROUNDWORK_REVIEW_ENGINE!==engine.name())continue;
    const browser=await engine.launch(engine.name()==='chromium'?{args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}: {});
    const context=await browser.newContext({baseURL,acceptDownloads:true});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(10000);
    const btn=name=>page.getByRole('button',{name,exact:true});
    try{
      await page.goto('/');
      await page.locator('.header-contact').click();
      await requireStudioLogin(page);
      await page.goto('/design?device=shared');
      await requireStudioLogin(page);
      await page.goto('/trial');
      await requireStudioLogin(page);
      const notice=page.getByText(/Taking part in a scheduled trial/);
      await notice.waitFor();
      await page.getByRole('link',{name:'Create an account',exact:true}).click();
      await page.waitForURL('**/signup');
      await notice.waitFor();
      await page.getByRole('link',{name:'Sign in',exact:true}).click();
      await signInToStudio(page,baseURL,'/trial',{otp:true});
      for(const width of [320,390,768,1280]){
        await page.setViewportSize({width,height:820});
        await page.goto('/trial');
        await btn("Open study").waitFor();
        await page.getByText(/speak to your facilitator/).waitFor();
        assert.equal(await page.getByRole("checkbox").isChecked(),false);
        await btn("Sign out").click();
        await btn("Stay signed in").click();
        await btn("Open study").waitFor();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth || document.querySelector('.trial-page').scrollWidth>innerWidth),false);
        if(process.env.GROUNDWORK_STUDIO_SCREENSHOTS && [390,1280].includes(width))
          await page.screenshot({path:join(process.env.GROUNDWORK_STUDIO_SCREENSHOTS,engine.name()+width+'-trial.png')});
      }
      await page.setViewportSize({width:390,height:844});
      await btn('Open study').click();
      await btn('Continue drawing').waitFor();
      assert.equal(await btn("Download feedback").count(),0);
      await page.keyboard.press('Escape');
      await btn("New room").click();
      await btn("Create room").click();
      await btn("Keep in tab").click();
      await page.getByText("Only in memory",{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.includes("local-studio"))),false);
      await btn("Sign out").click();
      await page.getByText(/Signing out clears this practice drawing/).waitFor();
      await btn("Stay signed in").click();
      await page.getByText("Only in memory",{exact:true}).waitFor();
      await page.reload();
      await page.setViewportSize({width:1280,height:820});
      await page.getByRole('button',{name:/Design office/}).click();
      const requests=[];
      const observe=request=>requests.push(request);
      page.on("request",observe);
      await page.getByRole("checkbox").check();
      const start=Date.now();
      await btn('Open study').click();
      await btn("Continue drawing").waitFor();
      const openMs=Date.now()-start;
      await page.getByRole('searchbox').fill("without a mouse");
      await page.getByText("Work without a mouse",{exact:true}).click();
      await page.getByLabel("Revise the design").selectOption("Blocked");
      await page.getByLabel(/Satisfaction/).fill("6");
      const privateNote="Private-test-"+randomBytes(12).toString("hex");
      await page.getByRole("textbox",{name:/What happened/}).fill(privateNote);
      const [f]=await Promise.all([page.waitForEvent("download"),btn("Download feedback").click()]);
      const feedback=JSON.parse(await readFile(await f.path(),"utf8"));
      assert.equal(feedback.brief,"office");
      assert.equal(feedback.tasks[1].result,"Blocked");
      assert.equal(feedback.note,privateNote);
      await page.getByText(/Keep this file private/).waitFor();
      assert.equal(feedback.errors,0);
      await btn("Discard feedback and stop recording").click();
      await page.getByText(/Recording stopped/).waitFor();
      assert.equal(await btn("Download feedback").count(),0);
      await btn("Continue drawing").click();
      await btn("Trial guide").click();
      assert.equal(await page.getByRole("textbox",{name:/What happened/}).count(),0);
      assert.equal(await page.evaluate(note=>[localStorage,sessionStorage].some(store=>
        Object.values(store).some(value=>value.includes(note))),privateNote),false);
      page.off("request",observe);
      assert.ok(requests.every(r=>["GET","HEAD","OPTIONS"].includes(r.method()) &&
        !r.url().includes(privateNote) && !JSON.stringify(r.headers()).includes(privateNote)));
      await page.keyboard.press("Escape");
      // Model only the session flag here. The PostgreSQL checks verify the real
      // server response and the payment-route refusals for both deployments.
      const meRoute=baseURL+"/api/auth/me";
      const billingRequests=[];
      const observeBilling=r=>{if(new URL(r.url()).pathname.startsWith("/api/payments/"))billingRequests.push(r.method())};
      page.on("request",observeBilling);
      await page.route(meRoute,async route=>{
        const response=await route.fetch({maxRedirects:0});
        const body=await response.json();
        if(body.user)body.user.trial=true;
        await route.fulfill({response,json:body});
      });
      await page.goto("/dashboard");
      await page.getByRole("link",{name:"Choose a study",exact:true}).waitFor();
      assert.equal(await page.locator('a[href="/billing"]').count(),0);
      await page.goto("/billing");
      await btn("Open study").waitFor();
      await page.goto("/billing/checkout/practice");
      await btn("Open study").waitFor();
      page.off("request",observeBilling);
      assert.deepEqual(billingRequests,[]);
      await page.unroute(meRoute);
      await page.goto("/dashboard");
      await page.getByRole("link",{name:"Plan & billing",exact:true}).waitFor();
      const expanded=await roomStudioFlow(page);
      await btn("Sign out").click();
      await page.getByText(/Local studio drawings and versions are separate/).waitFor();
      await btn("Stay signed in").click();
      await page.goto('/trial');
      await page.setViewportSize({width:390,height:844});
      await btn("Open study").click();
      await btn("Continue drawing").click();
      await btn("Sign out").click();
      await page.route("**/api/auth/logout", route => route.fulfill({status:503,json:{error:"Unavailable"}}));
      await btn("Keep local data & sign out").click();
      await page.getByRole("dialog").getByRole("alert").filter({hasText:/Sign-out was not confirmed/}).waitFor();
      assert.equal((await context.request.get('/api/auth/me')).status(),200);
      await page.unroute("**/api/auth/logout");
      await btn("Retry sign-out").click();
      await requireStudioLogin(page);
      assert.equal((await context.request.get('/api/auth/me')).status(),401);
      assert.equal((await context.request.get('/api/projects')).status(),401);
      await page.goto('/trial');
      await requireStudioLogin(page);
      await page.goto('/workspace-guide.html');
      const room = await page.locator('#sample-edit').getAttribute('href');
      assert.ok(room.startsWith('/design#room?'));
      await page.locator('#sample-edit').click();
      await signInToStudio(page,baseURL,room);
      await btn('Create room').waitFor();
      assert.deepEqual(errors,[]);
      results.push({engine:engine.name(),openMs,requiresLogin:true,otpResume:true,cancelKeptDrawing:true,logoutRetry:true,logout:true,roomResume:true,trialBillingHidden:true,ordinaryBillingPreserved:true,facilitatedHelp:true,feedbackNoWrites:true,discardConfirmed:true,consent:true,privacy:true,feedback:true,...expanded});
    } catch(error) {
      console.error((await page.getByRole("dialog").allTextContents()).join(" ").slice(0,220));
      if(process.env.GROUNDWORK_STUDIO_SCREENSHOTS)await page.screenshot({path:join(process.env.GROUNDWORK_STUDIO_SCREENSHOTS,engine.name()+'-fail.png')});
      throw error;
    } finally{await browser.close()}
  }
  assert.ok(results.length);
}finally{
  await new Promise(done=>server.close(done));
  await rm(directory,{recursive:true,force:true});
  await writeEvidence(evidenceFile,{results});
}
