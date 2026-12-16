// Run after building both packages. Set GROUNDWORK_PLAYWRIGHT_MODULE to a local Playwright entry.
// Uses disposable SQLite, synthetic accounts, loopback only and the development mail adapter.
import assert from 'node:assert/strict';
import { signInToStudio } from './studio-login.mjs';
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

async function api(client, method, url, status, data, csrf) {
  const response = await client.fetch(url, { method, data, headers: csrf ? { 'X-CSRF-Token': csrf } : undefined });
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
  for (const engine of [chromium, webkit]) {
    if (process.env.GROUNDWORK_REVIEW_ENGINE && process.env.GROUNDWORK_REVIEW_ENGINE !== engine.name()) continue;
    const browser = await engine.launch(engine.name() === 'chromium' ? { args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } : {});
    try {
      const email = await createAccount(browser, 'room');
      const guest = await browser.newContext({baseURL, viewport:{width:1280,height:800}, acceptDownloads:true});
      const page = await guest.newPage();
      page.setDefaultTimeout(15000);
      const btn = name => page.getByRole('button',{name,exact:true});
      const panel = name => page.getByRole('complementary',{name,exact:true});
      const model = panel("Model explorer");
      const props = panel("Contextual inspector");
      const length = page.getByRole("spinbutton",{name:"Length m",exact:true});
      await page.goto("/");
      const shared = page.getByRole("link", {name:"Shared device? Sign in for a temporary drawing"});
      await shared.focus();
      await page.keyboard.press("Enter");
      await signInToStudio(page, baseURL, "/design?device=shared", { email, password: "GroundworkLoopbackProof123" });
      await model.waitFor();
      const keep = btn("Keep in tab");
      await keep.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Only in memory", {exact:true}).waitFor();
      await btn("Versions").focus();
      await page.keyboard.press("Enter");
      await page.getByText(/Shared device. Drawings and versions/).waitFor();
      await page.keyboard.press("Escape");
      await page.getByText(/Shared device. Drawings and versions/).waitFor({state:"hidden"});
      await page.reload();
      await keep.waitFor();
      assert.equal(await page.getByText("Only in memory", {exact:true}).count(),0);
      await page.goto("/design");
      await model.waitFor();
      await props.waitFor();
      const widths = [390, 320, 760, 768, 899, 900, 1280, 390];
      for (const width of widths) {
        await page.setViewportSize({width, height:844});
        if (width < 900) {
          await model.waitFor({state:'hidden'});
          await props.waitFor({state:'hidden'});
        } else await props.waitFor();
        for (const name of ['Toggle model explorer','Toggle properties inspector']) {
          const box = await btn(name).boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= width + .1, name + " clipped at " + width);
        }
      }
      await page.reload();
      await btn("Versions").click();
      await page.getByRole("checkbox", {name:/Automatic recovery/}).check();
      await page.keyboard.press("Escape");
      await btn("Guided mode").click();
      await btn('Plan').click();
      await btn("Toggle model explorer").click();
      await model.getByText("Interior partition",{exact:true}).click();
      await model.waitFor({state:'hidden'});
      await props.waitFor();
      const original = await length.inputValue();
      await length.fill("-1");
      await length.press("Enter");
      assert.equal(await length.inputValue(), original);
      const revised = String(Number((Number(original)+.3048).toFixed(4)));
      await length.fill(revised);
      await length.press("Enter");
      await page.getByText('Draft',{exact:true}).first().waitFor();
      assert.equal(await length.inputValue(), revised);
      await btn('Versions').click();
      await page.getByText('Automatic recovery',{exact:true}).waitFor();
      await page.keyboard.press("Escape");
      await btn('Save locally').click();
      await page.getByText('Saved in this browser',{exact:true}).first().waitFor();
      await btn('Versions').click();
      await page.getByText('Continue on another device',{exact:true}).click();
      const [file] = await Promise.all([page.waitForEvent('download'),btn("Download transfer file").click()]);
      const bytes = await readFile(await file.path());
      await page.keyboard.press("Escape");
      await btn('Full tools').click();
      await btn("Coordination").click();
      await btn("Check physical intersections").click();
      const status = props.getByText(/groups · .*mesh findings/);
      const total = await status.innerText();
      const counts = total.match(/\d+/g).map(Number);
      assert.ok(counts[0] > 0 && counts[0] === counts[1] && counts[2] > counts[1]);
      const contacts = props.getByLabel("Hide coplanar contacts");
      await contacts.check();
      await props.getByText('Coplanar contact',{exact:true}).first().waitFor({state:'hidden'});
      assert.ok(parseInt(await status.innerText()) < counts[0]);
      await contacts.uncheck();
      const summaries = props.locator('article summary').filter({hasText:/mesh results?/});
      await summaries.first().click();
      await props.locator('article li').first().waitFor();
      assert.equal(await props.locator('article li').count(),counts[2]);
      await btn("Collapse properties").click();
      await btn("Open documentation and export options").click();
      await btn("Set centre section").click();
      await btn("Set centre section").waitFor({state:"detached"});
      await page.getByLabel("Section plane axis").waitFor();
      await guest.close();

      // Fresh browser profile, no account cookies or storage copied from the author.
      const receiver = await browser.newContext({baseURL, viewport:{width:1440,height:900}});
      const next = await receiver.newPage();
      next.setDefaultTimeout(15000);
      const click = name => next.getByRole("button",{name, exact:true}).first().click();
      await next.goto('/login');
      await click('Email code');
      await next.getByLabel('Email or username',{exact:true}).fill(email);
      const response = next.waitForResponse(r => r.url() === baseURL + '/api/auth/otp/request').then(r=>r.json());
      await click('Send me a code');
      const {devOtp} = await response;
      assert.ok(/^\d{6}$/.test(devOtp), 'Expected simulated mail on loopback');
      await next.getByLabel('6-digit code',{exact:true}).fill(devOtp);
      await click('Sign in with code');
      await next.waitForURL('**/dashboard');
      await click('New project');
      assert.equal(await next.getByText('Use browser drawing',{exact:true}).count(),0);
      await next.getByLabel('Project name',{exact:true}).fill('Room from phone');
      const upload = next.getByLabel('Import transfer file');
      const setFile = buffer => upload.setInputFiles({name:'room.groundwork.json',mimeType:'application/json',buffer});
      await setFile(bytes.subarray(0,60));
      await click('Create & open');
      await next.getByText(/Invalid or modified drawing/).first().waitFor();
      await setFile(bytes);
      await click('Create & open');
      await next.waitForURL('**/editor/*');
      await next.reload();
      await next.getByText('Interior partition',{exact:true}).first().click();
      assert.equal(await next.getByRole("spinbutton",{name:"Length m",exact:true}).inputValue(),revised);
      await receiver.close();
      results.push({engine:engine.name(), widths, invalidEditReverted:true, original, revised,
        findings:counts[2], groups:counts[1], filterRestored:true, recoveryCopy:true, explicitSection:true, simulatedEmailLogin:true,
        corruptFileRejected:true, separateProfileReopen:true});
      console.log(JSON.stringify(results.at(-1)));
    } finally { await browser.close(); }
  }
  assert.ok(results.length > 0, 'Select a supported browser.');
} finally {
  await new Promise(resolveClose => server.close(resolveClose));
  await rm(directory, { recursive: true, force: true });
  await writeEvidence(evidenceFile, { results });
}
