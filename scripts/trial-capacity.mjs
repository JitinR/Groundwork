// Synthetic API exercise. No remote target, mail delivery, deployment secrets or external data.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import dotenv from 'dotenv';
import { trialSchema } from './trial-schema.mjs';

const sizes = [40, 50, 100];
const [, script, mode, count] = process.argv;
assert.ok(['--sqlite', '--postgres'].includes(mode) && process.argv.length <= 4);
const postgres = mode === '--postgres';
if (postgres) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.GITHUB_JOB, 'backup-drill');
}
if (!count) {
  // A fresh process and database per cohort. Stop on the first failing cohort.
  for (const size of sizes) {
    const child = spawnSync(process.execPath, ['--import', 'tsx', script, mode, String(size)], {
      stdio: 'inherit', timeout: 180_000,
    });
    assert.equal(child.status, 0, 'Trial capacity check failed at ' + size);
  }
  process.exit(0);
}
const size = Number(count);
assert.ok(sizes.includes(size));
dotenv.config = () => ({ parsed: {} });
for (const key of Object.keys(process.env)) {
  if (!['PATH', 'HOME', 'TMPDIR', 'TZ'].includes(key)) delete process.env[key];
}
const directory = await mkdtemp(join(tmpdir(), 'groundwork-cohort-'));
Object.assign(process.env, {
  GROUNDWORK_TRIAL_MONITOR_OWNER_SHA256: createHash('sha256').update('facilitator@example.invalid').digest('hex'),
  NODE_ENV: 'test', GROUNDWORK_TRIAL: '1', GROUNDWORK_DATA_DIR: directory, BIND_HOST: '127.0.0.1',
  MASTER_KEY: randomBytes(32).toString('base64'), PAYMENTS_MODE: 'disabled', GROUNDWORK_DEV_OTP: '1',
  MAIL_PROVIDER: 'console', DATABASE_PROVIDER: postgres ? 'supabase' : 'sqlite', DATABASE_POOL_MAX: '2',
});
// Console delivery must never publish test codes in job logs.
console.info = console.log = () => {};

async function prepareDatabase() {
  const { default: pg } = await import('pg');
  const { postgresMigrationSql } = await import('../server/src/postgresDatabase.ts');
  const dbName = 'groundwork_capacity_' + size;
  const role = 'capacity_' + size;
  const password = randomBytes(24).toString('hex');
  async function run(database, sql) {
    const admin = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres',
      password: 'synthetic-ci-only', database, ssl: false });
    await admin.connect();
    try { await admin.query(sql); } finally { await admin.end(); }
  }
  // These databases live only for the lifetime of the disposable CI service.
  await run('groundwork_restore_source', 'CREATE DATABASE ' + dbName);
  const migrations = await postgresMigrationSql();
  await run(dbName, [migrations, trialSchema(migrations),
    "CREATE ROLE " + role + " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '" +
      password + "' IN ROLE groundwork_trial_runtime;"].join('\n'));
  process.env.DATABASE_URL = 'postgresql://' + role + ':' + password + '@127.0.0.1:5432/' + dbName;
}

const percentile = (values, quantile) =>
  Math.ceil([...values].sort((a, b) => a - b)[Math.ceil(values.length * quantile) - 1]);
async function exercise(base) {
  const { study, briefs } = await import('../client/src/lib/trial.ts');
  const times = [], phases = {};
  function client(i, email = 'qa_' + i + '@example.invalid') {
    const password = 'Trial-' + randomBytes(18).toString('hex') + '-1';
    const cookies = new Map();
    let csrf = '';
    async function call(method, route, status, body) {
      const start = performance.now();
      const response = await fetch(base + '/api' + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf,
          cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const header of response.headers.getSetCookie()) {
        const [key, value] = header.split(';', 1)[0].split('=');
        if (value) cookies.set(key, value); else cookies.delete(key);
      }
      const data = await response.json();
      times.push(performance.now() - start);
      assert.equal(response.status, status);
      if (data.csrfToken) csrf = data.csrfToken;
      return data;
    }
    return { call, email, password, design: JSON.stringify(study(briefs[i % briefs.length])) };
  }
  const participants = Array.from({ length: size }, (_, i) => client(i));
  const host = client(0, 'facilitator@example.invalid');
  const monitor = '/trial-monitor/';
  const summary = async () => (await host.call('GET', monitor + 'summary', 200)).run;
  await host.call('GET', monitor + 'summary', 401);
  const verify = await host.call('POST','/auth/signup',201,{email:host.email, password:host.password, confirmPassword:host.password});
  await host.call('POST','/auth/verify-email',200,{email:host.email,code:verify.devOtp});
  assert.equal(await summary(), null);
  await host.call('POST', monitor + 'start', 201, {});
  await host.call('POST', monitor + 'start', 409, {});
  const { group } = await summary();
  assert.ok(/^[a-f0-9]{32}$/.test(group));
  await host.call('POST',monitor+'pulse',403,{group,event:'join'});
  times.length = 0;
  const started = performance.now();
  async function phase(name, action) {
    const before = times.length;
    const results = await Promise.allSettled(participants.map(action));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) {
      const problem = failures[0].reason;
      const status = Number.isInteger(problem.actual) ? problem.actual : problem.name;
      throw Error(name + ' failed for ' + failures.length + ' participants, first result ' + status);
    }
    assert.equal(times.length - before, size);
    phases[name] = percentile(times.slice(before), .95);
  }
  await phase('bootstrap', p => p.call('GET', '/auth/bootstrap', 200));
  await phase('signedOut', p => p.call('GET', '/auth/me', 401));
  await phase('signup', async p => {
    const result = await p.call('POST', '/auth/signup', 201,
      { email: p.email, password: p.password, confirmPassword: p.password, country: 'IN' });
    assert.ok(result.devOtp && !result.emailDelivered);
    p.code = result.devOtp;
  });
  await phase('verifyEmail', async p => {
    const { user } = await p.call('POST', '/auth/verify-email', 200, { email: p.email, code: p.code });
    assert.ok(user.trial && user.email === p.email);
    p.id = user.id;
  });
  assert.equal(new Set(participants.map(p => p.id)).size, size);
  await phase('endSignup', p => p.call('POST', '/auth/logout', 200, {}));
  await phase('requestCode', async p => {
    const result = await p.call('POST', '/auth/otp/request', 200, { email: p.email });
    assert.ok(result.devOtp && !result.delivered);
    p.code = result.devOtp;
  });
  await phase('login', async p => {
    const { user } = await p.call('POST', '/auth/otp/verify', 200, { email: p.email, code: p.code });
    assert.ok(user.id === p.id && user.trial);
  });
  await phase('session', async p => {
    const { user } = await p.call('GET', '/auth/me', 200);
    assert.ok(user.id === p.id);
  });
  const participant = participants[0];
  const pulse = (p, event, status = 200, extra = {}) => p.call('POST', monitor + 'pulse',status,{group,event,...extra});
  await participant.call('GET', monitor + 'summary', 403);
  await participant.call('POST', monitor + 'start', 403, {});
  await participant.call('POST', monitor + 'end', 403, {group});
  await pulse(participant,'edit',410);
  await pulse(participant,'join',410,{group:'f'.repeat(32)});
  await pulse(participant,'join',400,{drawing:'rejected'});
  await phase('join', p => pulse(p,'join'));
  await pulse(participant,'join');
  assert.equal((await summary()).joined,size);
  await phase('openEditor', p => pulse(p,'visible'));
  const initial = await summary();
  assert.equal(initial.fresh,size);
  assert.equal(initial.visible,size);
  assert.equal(initial.working,0);
  await phase('create', async p => {
    const project = await p.call('POST', '/projects', 201, { name: 'Practice', projectType: 'house' });
    assert.ok(project.id);
    p.path = '/projects/' + project.id;
  });
  await phase('save', p => p.call('PATCH', p.path, 200, { designData: p.design, baseRevision: 0 }));
  await phase('edited', p => pulse(p,'edit'));
  const live = await summary();
  assert.equal(live.working,size);
  assert.equal(live.edited,size);
  assert.ok(!JSON.stringify(live).includes('example.invalid'));
  await phase('reopen', async p => {
    const project = await p.call('GET', p.path, 200);
    assert.ok(project.accountId === p.id);
    assert.deepEqual(project.design, JSON.parse(p.design));
  });
  await phase('isolation', (p, i) => p.call('GET', participants[(i + 1) % size].path, 404));
  await phase('logout', p => p.call('POST', '/auth/logout', 200, {}));
  await phase('signedOutAgain', p => p.call('GET', '/auth/me', 401));
  await phase('privateAfterLogout', p => p.call('GET', p.path, 401));
  const closed = await summary();
  assert.equal(closed.signedIn,0);
  assert.equal(closed.working,0);
  assert.equal(closed.departed,size);
  await host.call('POST',monitor+'end',409,{group:'f'.repeat(32)});
  await host.call('POST',monitor+'end',200,{group});
  assert.equal(await summary(),null);
  process.stdout.write('GROUNDWORK_TRIAL_RESULT ' + JSON.stringify({
    users: size, database: postgres ? 'PostgreSQL 17' : 'SQLite', sharedIP: true, syntheticMail: true,
    monitored:live.working, remaining:closed.signedIn, requests: times.length, errors: 0, elapsedMs: Math.round(performance.now() - started),
    p95Ms: percentile(times, .95), p99Ms: percentile(times, .99), phaseP95Ms: phases,
  }) + '\n');
}

let server, database;
try {
  if (postgres) await prepareDatabase();
  const { app } = await import('../server/src/index.ts');
  database = (await import('../server/src/db.ts')).db;
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await exercise('http://127.0.0.1:' + server.address().port);
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  if (database) {
    await (await import('../server/src/telemetry.ts')).drainTelemetry();
    await database.close();
  }
  await rm(directory, { recursive: true, force: true });
}
