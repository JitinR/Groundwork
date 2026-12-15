import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { createCadObject } from '../client/src/lib/cadModel.ts';
import { defaultDesign } from '../client/src/types.ts';

const playwrightEntry = process.env.GROUNDWORK_PLAYWRIGHT_MODULE;
if (!playwrightEntry) throw new Error('Set GROUNDWORK_PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
const rounds = Number(process.env.GROUNDWORK_REVIEW_ROUNDS ?? '5');
assert.ok(Number.isSafeInteger(rounds) && rounds >= 0 && rounds <= 20, 'Use 0–20 rounds per browser.');
const capacityRounds = Number(process.env.GROUNDWORK_REVIEW_CAPACITY_ROUNDS ?? '0');
assert.ok(Number.isSafeInteger(capacityRounds) && capacityRounds >= 0 && capacityRounds <= 10, 'Use 0–10 capacity rounds per browser.');
const evidenceFile = process.env.GROUNDWORK_REVIEW_EVIDENCE;
const requestedEngine = process.env.GROUNDWORK_REVIEW_ENGINE;
const engines = requestedEngine ? [requestedEngine] : ['chromium', 'webkit'];
assert.ok(engines.every(engine => ['chromium', 'webkit'].includes(engine)) && rounds + capacityRounds > 0, 'Choose a browser and at least one trial.');

async function writeEvidence(path, data) {
  if (!path) return;
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, JSON.stringify({ environment: 'loopback', synthetic: true, ...data }, null, 2) + '\n');
}

if (!process.env.GROUNDWORK_REVIEW_BATCH) {
  // Keep each batch under the application's normal per-IP request budget.
  const batchRoot = await mkdtemp(join(tmpdir(), 'groundwork-review-batches-'));
  const results = [], capacity = [], failures = [];
  try {
    for (const engine of engines) {
      const batches = [];
      for (let offset = 0; offset < rounds; offset += 2) batches.push([Math.min(2, rounds - offset), 0, offset]);
      if (capacityRounds) batches.push([0, capacityRounds, 0]);
      for (const [reviewCount, capacityCount, offset] of batches) {
        const name = `${engine}-${reviewCount ? `review-${offset}` : 'capacity'}`;
        const report = join(batchRoot, `${name}.json`);
        const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
          stdio: 'inherit', env: { ...process.env, GROUNDWORK_REVIEW_BATCH: name, GROUNDWORK_REVIEW_ENGINE: engine,
            GROUNDWORK_REVIEW_ROUNDS: String(reviewCount), GROUNDWORK_REVIEW_CAPACITY_ROUNDS: String(capacityCount), GROUNDWORK_REVIEW_EVIDENCE: report },
        });
        const [code] = await once(child, 'exit');
        if (code !== 0) failures.push(name);
        const recorded = await readFile(report, 'utf8').then(JSON.parse).catch(() => null);
        if (recorded) {
          results.push(...recorded.results.map(result => ({ ...result, round: result.round + offset })));
          capacity.push(...recorded.capacity);
        }
      }
    }
    await writeEvidence(evidenceFile, { results, capacity, failures });
    assert.deepEqual(failures, [], 'Some browser batches failed. Review their logs and the partial evidence.');
  } finally { await rm(batchRoot, { recursive: true, force: true }); }
  process.exit(0);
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
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const results = [];
const capacity = [];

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
    const verified = await api(context.request, 'POST', '/api/auth/verify-email', 200, { email, code: signup.devOtp });
    return { email, csrf: verified.csrfToken, state: await context.storageState() };
  } finally { await context.close(); }
}

async function waitForSavedLength(request, project, length) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const saved = await api(request, 'GET', project, 200);
    if (Math.abs((saved.design.drafts[1]?.w ?? 0) - length) < 1e-6) return saved;
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  throw new Error(`The queued ${length} m edit did not reach the saved project.`);
}

async function confirmArtifact(request, path, hash) {
  const artifact = await request.get(path);
  assert.equal(artifact.status(), 200);
  assert.equal(sha256(await artifact.body()), hash);
}

async function publishDrawingIssue(editor) {
  await editor.getByRole('button', { name: 'Open project history' }).click();
  await editor.getByRole('button', { name: 'Prepare drawing issue' }).click();
  await editor.getByRole('list', { name: 'Prepared drawing files' }).waitFor();
  const pending = editor.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/share-links'));
  await editor.getByRole('button', { name: 'Publish drawing issue' }).click();
  const response = await pending;
  assert.equal(response.status(), 201);
  // Read the link the owner actually received. Chromium may discard a POST
  // body before the test runner reads it, even after a successful publish.
  const link = editor.locator('a[href*="/share/"]');
  await link.waitFor({ state: 'visible' });
  const url = new URL(await link.getAttribute('href'), baseURL);
  assert.equal(url.origin, baseURL);
  assert.match(url.pathname, /^\/share\/[\w-]+$/);
  const token = url.pathname.split('/').at(-1);
  const request = editor.context().request;
  const snapshot = await api(request, 'GET', `/api/share/${token}`, 200);
  const history = await api(request, 'GET', response.url(), 200);
  const matches = history.links.filter(item => item.active && item.pinnedRevision === snapshot.pinnedRevision
    && item.issue?.manifestSha256 === snapshot.issue.manifestSha256);
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0].issue, snapshot.issue);
  return { ...matches[0], url: url.href, token };
}

async function runReview(browser, browserName, round, ownerIdentity, reviewerIdentity) {
  const started = performance.now();
  const view = { baseURL, acceptDownloads: true, viewport: { width: 1440, height: 1080 } };
  const owner = await browser.newContext({ ...view, storageState: ownerIdentity.state });
  const reviewer = await browser.newContext({ ...view, storageState: reviewerIdentity.state });
  const editor = await owner.newPage();
  const recipient = await reviewer.newPage();
  editor.setDefaultTimeout(15_000);
  recipient.setDefaultTimeout(15_000);
  let projectPath;
  try {
    const project = await api(owner.request, 'POST', '/api/projects', 201, { name: `Measured apartment ${browserName} ${round}`, projectType: 'house' }, ownerIdentity.csrf);
    projectPath = `/api/projects/${project.id}`;
    const model = defaultDesign();
    model.room = { ...model.room, widthMm: 9144, depthMm: 9144 };
    model.cad = { version: 1 };
    model.drafts = [
      { ...createCadObject('slab'), label: 'Measured floor', w: 9.144, d: 9.144 },
      { ...createCadObject('wall'), label: 'Dining partition', w: 4.5, d: .12 },
    ];
    const saved = await api(owner.request, 'PATCH', projectPath, 200, { baseRevision: 0, widthMm: 9144, depthMm: 9144, designData: JSON.stringify(model) }, ownerIdentity.csrf);
    const snapshot = await api(owner.request, 'POST', `${projectPath}/revisions`, 201, { name: 'Original measured plan' }, ownerIdentity.csrf);
    await api(owner.request, 'POST', `/api/collaboration/${project.id}/members`, 201, { identifier: reviewerIdentity.email, role: 'viewer' }, ownerIdentity.csrf);

    const lengthField = editor.getByRole('spinbutton', { name: 'Length m', exact: true });
    const partition = editor.getByRole('button', { name: /Dining partition/ }).filter({ hasText: 'Dining partition' });
    await editor.goto(`/editor/${project.id}`);
    await partition.click();
    await owner.setOffline(true);
    await editor.waitForFunction(() => !navigator.onLine);
    await lengthField.fill('4.8048');
    await lengthField.press('Enter');
    await editor.getByText('Offline: changes queued safely', { exact: true }).waitFor();
    assert.equal((await api(reviewer.request, 'GET', projectPath, 200)).revision, saved.revision);
    await owner.setOffline(false);
    const edited = await waitForSavedLength(owner.request, projectPath, 4.8048);
    await editor.reload();
    await partition.click();
    assert.equal(await lengthField.inputValue(), '4.8048');

    const published = await publishDrawingIssue(editor);
    assert.equal(published.pinnedRevision, edited.revision);
    assert.equal(published.issue.artifacts.length, 2);

    await recipient.goto(published.url);
    await recipient.getByRole('combobox', { name: 'Decision for these issued files' }).selectOption('approved');
    const decisionResponse = recipient.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/decision'));
    await recipient.getByRole('button', { name: 'Record decision' }).click();
    const approval = await decisionResponse;
    assert.equal(approval.status(), 201);
    await recipient.getByText(/Recorded by .* for the issued files/).waitFor();

    const share = `/api/share/${published.token}`;
    const { decision } = await api(reviewer.request, 'GET', `${share}/decision`, 200);
    assert.equal(decision.decision, 'approved');
    assert.equal(decision.manifestSha256, published.issue.manifestSha256);
    const checkFiles = async () => {
      await Promise.all([
        ...published.issue.artifacts.map(file => confirmArtifact(reviewer.request, `${share}/artifacts/${file.kind}`, file.sha256)),
        confirmArtifact(reviewer.request, `${share}/artifacts/manifest`, published.issue.manifestSha256),
      ]);
    };
    await checkFiles();
    const stale = await api(owner.request, 'PATCH', projectPath, 409, { baseRevision: saved.revision, designData: JSON.stringify(model) }, ownerIdentity.csrf);
    assert.equal(stale.code, 'REVISION_CONFLICT');
    const restored = await api(owner.request, 'POST', `${projectPath}/revisions/${snapshot.id}/restore`, 200, { baseRevision: edited.revision }, ownerIdentity.csrf);
    assert.equal(restored.design.drafts[1].w, 4.5);
    await editor.reload();
    const reissued = await publishDrawingIssue(editor);
    assert.equal(reissued.pinnedRevision, restored.revision);
    assert.notEqual(reissued.issue.manifestSha256, published.issue.manifestSha256);
    assert.notEqual(reissued.issue.artifacts.find(file => file.kind === 'dxf')?.sha256, published.issue.artifacts.find(file => file.kind === 'dxf')?.sha256);
    const pinned = await api(reviewer.request, 'GET', share, 200);
    assert.equal(pinned.design.drafts[1].w, 4.8048);
    assert.equal(pinned.issue.manifestSha256, published.issue.manifestSha256);
    await checkFiles();

    await api(owner.request, 'DELETE', `${projectPath}/share-links/${published.id}`, 200, undefined, ownerIdentity.csrf);
    assert.equal((await reviewer.request.get(`${share}/artifacts/pdf`)).status(), 404);
    await editor.reload();
    await editor.getByRole('button', { name: 'Open project history' }).click();
    const download = editor.waitForEvent('download', { timeout: 15_000 });
    const revoked = editor.getByRole('button', { name: 'Download issue archive' }).locator('..');
    await revoked.filter({ hasText: `Drawing issue · revision ${published.pinnedRevision}` }).getByRole('button', { name: 'Download issue archive' }).click();
    const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
    for (const file of published.issue.artifacts) assert.equal(sha256(await zip.file(file.name).async('nodebuffer')), file.sha256);
    assert.equal(sha256(await zip.file('groundwork-issue-manifest.json').async('nodebuffer')), published.issue.manifestSha256);
    assert.equal(JSON.parse(await zip.file('groundwork-issue-decisions.json').async('string')).decisions.length, 1);
    return { browser: browserName, round, accepted: true, offlineReconnect: true, restoredRevision: restored.revision, issuedRevision: pinned.revision, reissuedRevision: reissued.pinnedRevision,
      manifestSha256: published.issue.manifestSha256, revokedRecipientDenied: true, archiveChecksumsMatched: true, elapsedMilliseconds: Math.round(performance.now() - started) };
  } finally {
    await owner.setOffline(false);
    if (projectPath) await api(owner.request, 'PATCH', projectPath, 200, { archived: true }, ownerIdentity.csrf).catch(() => undefined);
    await Promise.all([owner.close(), reviewer.close()]);
  }
}

async function measureCapacity(browser, browserName, ownerIdentity) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1080 }, storageState: ownerIdentity.state });
  const page = await context.newPage();
  page.setDefaultTimeout(35_000);
  let path;
  try {
    const project = await api(context.request, 'POST', '/api/projects', 201, { name: 'CAD capacity fixture', projectType: 'house' }, ownerIdentity.csrf);
    path = `/api/projects/${project.id}`;
    const design = defaultDesign();
    design.cad = { version: 1 };
    const kinds = ['wall', 'column', 'beam', 'slab'];
    design.drafts = Array.from({ length: 2000 }, (_, index) => ({
      ...createCadObject(kinds[index % kinds.length]), label: `Fixture element ${index + 1}`, x: index % 40 * 5, z: Math.floor(index / 40) * 5,
    }));
    await api(context.request, 'PATCH', path, 200, { baseRevision: 0, designData: JSON.stringify(design) }, ownerIdentity.csrf);
    const waitForWorkspace = async () => {
      await page.getByText('2000 authored objects', { exact: true }).waitFor();
      await page.getByRole('main', { name: 'CAD modeling workspace' }).locator('canvas').waitFor({ state: 'visible' });
    };
    const coldStarted = performance.now();
    await page.goto(`/editor/${project.id}`, { waitUntil: 'commit' });
    await waitForWorkspace();
    const coldOpenMs = Math.round(performance.now() - coldStarted);
    const warmStarted = performance.now();
    await page.reload({ waitUntil: 'commit' });
    await waitForWorkspace();
    const warmOpenMs = Math.round(performance.now() - warmStarted);
    await page.getByRole('searchbox', { name: 'Find model object' }).fill('Fixture element 1997');
    await page.getByRole('button', { name: /Fixture element 1997$/ }).filter({ hasText: 'Fixture element 1997' }).click();
    const length = page.getByRole('spinbutton', { name: 'Length m', exact: true });
    await length.fill('7.25');
    const saveResponse = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith(path));
    const saveStarted = performance.now();
    await length.press('Enter');
    const response = await saveResponse;
    assert.equal(response.status(), 200);
    await response.json();
    return { browser: browserName, objects: 2000, coldOpenMs, warmOpenMs, acknowledgedSaveMs: Math.round(performance.now() - saveStarted) };
  } finally {
    if (path) await api(context.request, 'PATCH', path, 200, { archived: true }, ownerIdentity.csrf).catch(() => undefined);
    await context.close();
  }
}

try {
  for (const engine of [chromium, webkit]) {
    if (process.env.GROUNDWORK_REVIEW_ENGINE && process.env.GROUNDWORK_REVIEW_ENGINE !== engine.name()) continue;
    const browser = await engine.launch(engine.name() === 'chromium' ? { args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } : {});
    try {
      const owner = await createAccount(browser, 'owner');
      const reviewer = await createAccount(browser, 'reviewer');
      for (let index = 1; index <= rounds; index++) {
        const result = await runReview(browser, engine.name(), index, owner, reviewer);
        results.push(result);
        console.log(JSON.stringify({ reviewQualification: result }));
      }
      for (let index = 0; index < capacityRounds; index++) {
        const measurement = await measureCapacity(browser, engine.name(), owner);
        capacity.push(measurement);
        console.log(JSON.stringify({ browserCapacity: measurement }));
      }
    } finally { await browser.close(); }
  }
  assert.ok(results.length + capacity.length > 0, 'The selected browser did not complete any trial.');
} finally {
  try {
    await writeEvidence(evidenceFile, { results, capacity });
  } finally {
    await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
    await rm(directory, { recursive: true, force: true });
  }
}
