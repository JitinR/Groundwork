// Exercise the built client and real auth middleware locally. No inbox or hosted traffic.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkFurniture, checkCodeEntry, checkPlanWarnings, checkRecoveredGuide } from './trial-regressions.mjs';
import dotenv from 'dotenv';
import { requireStudioLogin, signInToStudio } from './studio-login.mjs';

const { chromium, devices } = await import(process.env.GROUNDWORK_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.GROUNDWORK_PLAYWRIGHT_MODULE).href : 'playwright');
const screenshots = process.env.GROUNDWORK_STUDIO_SCREENSHOTS;
dotenv.config = () => ({ parsed: {} });
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'TMPDIR', 'TZ', 'PLAYWRIGHT_BROWSERS_PATH'].includes(key)) delete process.env[key];
}
const temp = await mkdtemp(join(tmpdir(), 'groundwork-desktop-'));
Object.assign(process.env, {
  NODE_ENV: 'test', GROUNDWORK_TRIAL: '1', BIND_HOST: '127.0.0.1', GROUNDWORK_DATA_DIR: temp,
  PAYMENTS_MODE: 'disabled', DATABASE_PROVIDER: 'sqlite', MAIL_PROVIDER: 'console',
  GROUNDWORK_DEV_OTP: '1', MASTER_KEY: randomBytes(32).toString('base64'),
});
console.info = console.log = () => {};
const { app } = await import('../server/dist/index.js');
const { db } = await import('../server/dist/db.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseURL = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ args: ['--enable-webgl','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const errors = [];
async function pageFor(options = {}) {
  const page = await browser.newPage({ baseURL, reducedMotion: 'reduce', ...options });
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  return page;
}
async function capture(page, name) {
  if (!screenshots) return;
  // Keep transient development codes and account details outside dialog evidence.
  const modal = page.getByRole('dialog');
  const surface = await modal.count() === 1 ? modal : page;
  await surface.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled', scale: 'css' });
}
const invite = '/trial#group=' + 'c'.repeat(32);
try {
  const profiles = [
    ['iphone', devices['iPhone 13']],
    ['android', devices['Pixel 7']],
    ['android-tablet', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Tablet) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36', hasTouch:true, viewport:{width:1280,height:800} }],
    ['tablet', devices['iPad Pro 11']],
    ['ipad-desktop', { userAgent: devices['Desktop Safari'].userAgent, hasTouch:true, viewport:{width:1194,height:834} }],
  ];
  const routes = ['/', '/trial', '/trial/monitor', '/login', '/signup', '/design', '/dashboard',
    '/editor/sample', '/share/sample', '/workspace-guide.html', '/studio.html', '/index.html'];
  for (const [name, device] of profiles) {
    const p = await pageFor(device);
    if (name === 'ipad-desktop') await p.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    });
    const requests = new Set();
    p.on('request', r => requests.add(new URL(r.url()).pathname));
    for (const path of routes) {
      await p.goto(path);
      await p.getByRole('heading', {name: 'Open Groundwork on a computer.'}).waitFor();
      assert.equal(await p.locator('canvas, #root, form, [data-install-groundwork], link[rel=manifest]').count(), 0);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' ' + path);
      if (path === '/trial') {
        assert.ok(await p.evaluate(() => document.querySelector('#computer-required footer').getBoundingClientRect().bottom <= innerHeight + 1), name + ' footer');
        await capture(p, name);
      }
    }
    const heavy = [...requests].filter(u => u.startsWith('/api/') || u === '/sw.js' || u.endsWith('.webmanifest')
      || (u.startsWith('/assets/') && u.endsWith('.js') && !u.startsWith('/assets/start-')));
    assert.deepEqual(heavy, [], name);
    await p.setViewportSize({width: 844, height: 390});
    await p.goto(invite);
    assert.equal(await p.locator('#computer-required').count(), 1);
    await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value: {writeText: async v => { window.copied = v; }}}));
    await p.getByRole('button',{name:'Copy private trial link'}).click();
    assert.equal(await p.evaluate(() => window.copied), baseURL + invite);
    await p.goto('/auth/complete?code=example#secret');
    await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value: undefined}));
    await p.getByRole('button',{name:'Copy home page link'}).click();
    assert.equal(await p.getByLabel('Desktop link').inputValue(), baseURL + '/');
    await p.goto('/privacy.html');
    assert.equal(await p.locator('#computer-required').count(), 0);
    await p.close();
    process.stdout.write('PASS ' + name + ' · ' + routes.length + ' routes, no app/API downloads, private handoff and clipboard fallback\n');
  }
  const p = await pageFor({ viewport: {width:1366, height:800} });
  await p.goto('/');
  const install = p.getByRole('button',{name:'Install app',exact:true}).first();
  await install.waitFor();
  await p.locator('link[rel=manifest]').waitFor({state:'attached'});
  const devtools = await p.context().newCDPSession(p);
  const manifest = await devtools.send('Page.getAppManifest');
  assert.deepEqual(manifest.errors, []);
  assert.equal(JSON.parse(manifest.data).display, 'standalone');
  const result = await devtools.send('Page.getInstallabilityErrors');
  assert.deepEqual(result.installabilityErrors, []);
  process.stdout.write('PASS Chromium manifest and installability checks\n');
  await capture(p, 'homepage');
  await p.setViewportSize({width:1024, height:768});
  await p.getByRole('button', {name:'Open navigation'}).click();
  await p.locator('#mobile-nav').waitFor();
  await p.keyboard.press('Escape');
  await p.locator('#mobile-nav').waitFor({state:'hidden'});
  await p.setViewportSize({width:1366, height:800});
  await p.goto('/trial');
  await requireStudioLogin(p);
  await install.waitFor();
  await capture(p,'desktop-login');
  await p.evaluate(() => {
    const evt = new Event('beforeinstallprompt', {cancelable:true});
    window.prompts = 0;
    evt.prompt = async () => { window.prompts++; };
    evt.userChoice = Promise.resolve({outcome:'dismissed'});
    window.dispatchEvent(evt);
  });
  await install.click();
  assert.equal(await p.evaluate(() => window.prompts), 1);
  await install.click();
  await p.getByRole('dialog',{name:'Install Groundwork'}).waitFor();
  await capture(p, 'installation');
  await p.keyboard.press('Escape');
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert.equal(await install.isVisible(), false);
  await signInToStudio(p, baseURL, '/trial', {otp:true, enterOtp:checkCodeEntry, checkResume:true});
  process.stdout.write('PASS formatted OTP, invalid input prevention and sign-in\n');
  await checkPlanWarnings(p, capture);
  process.stdout.write('PASS review SVG with specific warnings and clean SVG after correction\n');
  await checkRecoveredGuide(p, capture);
  process.stdout.write('PASS recovered study, named versions, feedback reset and attribution\n');
  await p.locator('.cad-workspace').waitFor();
  await p.setViewportSize({width:390, height:700});
  await p.locator('.cad-workspace').waitFor();
  await p.close();
  const laptop = await pageFor({ hasTouch:true, viewport:{width:1440,height:900} });
  await laptop.goto('/design');
  await requireStudioLogin(laptop);
  await laptop.goto('/trial');
  await signInToStudio(laptop, baseURL, '/trial', {otp:true});
  await laptop.locator('.trial-options button').filter({hasText:'Design office'}).click();
  for (const name of ['Open study','Continue drawing']) await laptop.getByRole('button',{name,exact:true}).click();
  await checkFurniture(laptop,true);
  process.stdout.write('PASS select, move and undo with mouse and touch laptop\n');
  await laptop.close();
  const standalone = await pageFor();
  await standalone.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = q => q === '(display-mode: standalone)' ? {matches:true} : match(q);
  });
  await standalone.goto('/design');
  await requireStudioLogin(standalone);
  assert.equal(await standalone.getByRole('button',{name:'Install app'}).count(), 0);
  assert.deepEqual(errors, []);
  process.stdout.write('PASS desktop sign-in, desktop install event simulation, fallback, OTP, drawing, resizing, touch laptop and standalone sign-in\n');
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
  await (await import('../server/dist/telemetry.js')).drainTelemetry();
  await db.close();
  await rm(temp, {recursive:true, force:true});
}
