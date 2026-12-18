/* Isolated PostgreSQL-engine API regression: no developer credentials, data or email. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { EventEmitter } = require('node:events');
const { PGlite } = require('@electric-sql/pglite');
require('dotenv').config = () => ({ parsed: {} });

async function run() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'groundwork-postgres-flow-'));
  const root = path.resolve(__dirname, '..');
  const engine = new PGlite();
  const trial = process.argv.includes('--trial');
  const schema = trial ? 'groundwork_trial' : 'groundwork';
  let server, database;
  let tail = Promise.resolve();
  async function acquire() {
    const previous = tail; let release;
    tail = new Promise(resolve => { release = resolve; });
    await previous; return release;
  }
  async function query(text, values = []) {
    if (text === 'COMMIT') await new Promise(resolve => setTimeout(resolve, 20));
    const result = await engine.query(text, values);
    for (const field of result.fields) if ([20, 1700].includes(field.dataTypeID)) {
      for (const row of result.rows) if (row[field.name] !== null) row[field.name] = String(row[field.name]);
    }
    return { rows: result.rows, fields: result.fields, command: result.command,
      rowCount: result.command === 'SELECT' ? result.rows.length : result.affectedRows, oid: 0 };
  }
  async function standaloneQuery(text, values) {
    const release = await acquire();
    try { return await query(text, values); } finally { release(); }
  }
  // Patch the CJS driver before its ESM namespace is created. Production uses real pg.Pool.
  require('pg').Pool = class extends EventEmitter {
    query(text, values) { return standaloneQuery(text, values); }
    async connect() { const release = await acquire(); return { query, release }; }
    async end() {}
  };
  Object.assign(process.env, {
    GROUNDWORK_TRIAL: trial ? '1' : '0', NODE_ENV: 'test', BIND_HOST: '127.0.0.1', MASTER_KEY: randomBytes(32).toString('base64'),
    GROUNDWORK_DATA_DIR: directory, DATABASE_PROVIDER: 'supabase', DATABASE_URL: 'postgresql://fixture:fixture@localhost/test',
    DATABASE_ADMIN_URL: '', DATABASE_SSL_CA_FILE: '', PAYMENTS_MODE: trial ? 'disabled' : 'demo', MAIL_PROVIDER: 'console',
    GROUNDWORK_DEV_OTP: '1', GROUNDWORK_SERVER_ROLE: 'authority', GROUNDWORK_AUTHORITY_GATEWAY_MODE: 'direct',
    NATIVE_WORKER_ENABLED: 'false', NATIVE_ISOLATION_ACKNOWLEDGED: 'false',
  });
  for (const key of ['DB_PATH','PREVIOUS_MASTER_KEY','SUPABASE_DB_URL','GROUNDWORK_AUTHORITY_URL','GROUNDWORK_SEED_DEMO',
    'AI_API_KEY','GEMINI_API_KEY','IMAGEN_API_KEY','RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET','PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET',
    'MAIL_HOST','MAIL_USER','MAIL_PASS','RESEND_API_KEY']) delete process.env[key];
  try {
    const load = file => import(pathToFileURL(path.join(root, file)).href);
    const { postgresMigrationSql } = await load('server/src/postgresDatabase.ts');
    await engine.exec(await postgresMigrationSql());
    if (trial) {
      const { trialSchema } = await load('scripts/trial-schema.mjs');
      await engine.exec(trialSchema(await postgresMigrationSql()));
      await engine.exec('SET ROLE groundwork_trial_runtime');
      await assert.rejects(() => engine.query('SELECT 1 FROM groundwork.users LIMIT 0'),{code:'42501'});
    } else await engine.exec('SET ROLE groundwork_runtime');
    const [{ app }, { db, now }, { hashPassword, sha256Hex }, { buildDxf }] = await Promise.all([
      load('server/src/index.ts'), load('server/src/db.ts'), load('server/src/crypto.ts'),
      load('client/src/lib/dxf.ts'),
    ]);
    database = db;
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const base = `http://127.0.0.1:${server.address().port}`;
    class Client {
      cookies = new Map(); csrf = '';
      async request(method, endpoint, body, headers = {}, binary = false) {
        const response = await fetch(base + endpoint, { method,
          headers: { 'content-type': 'application/json', cookie: [...this.cookies].map(([k,v]) => `${k}=${v}`).join('; '), ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}), ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        for (const cookie of response.headers.getSetCookie()) {
          const [key,value] = cookie.split(';',1)[0].split('='); this.cookies.set(key,value);
        }
        const data = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
        if (!binary && data.csrfToken) this.csrf = data.csrfToken;
        return { status: response.status, data, cacheControl: response.headers.get('cache-control') };
      }
    }
    const password = `Fixture-${randomBytes(16).toString('hex')}-1`;
    const hashed = hashPassword(password);
    for (const id of ['pg-owner','pg-other']) await db.prepare(`INSERT INTO users
      (id,email,username,email_verified,password_salt,password_hash,country,password_changed_at,created_at,updated_at)
      VALUES(?,?,?,1,?,?,'IN',?,?,?)`).run(id, `${id}@example.invalid`, id === 'pg-owner' ? 'pg_owner' : null, hashed.salt, hashed.hash, now(), now(), now());
    const owner = new Client();
    assert.equal((await owner.request('POST','/api/auth/login',{ email:'PG-OWNER@EXAMPLE.INVALID', password })).status,200);
    const sessionUser = (await owner.request('GET','/api/auth/me')).data.user;
    assert.equal(sessionUser.id,'pg-owner');
    assert.equal(sessionUser.trial,trial ? true : undefined);
    if (trial) {
      const health = await owner.request('GET','/api/health');
      assert.equal(health.data.trial,true);
      assert.equal(health.data.billing,false);
      for(const path of ['/api/payments/create','/api/organizations/demo/billing/seats']){
        const blocked=await owner.request('POST',path,{});
        assert.equal(blocked.data.code,'trial_billing_disabled');
      }
    }
    const created = await owner.request('POST','/api/projects',{ name:'PostgreSQL project',projectType:'house' });
    assert.equal(created.status,201,JSON.stringify(created.data));
    const id = created.data.id;
    const design = { version:1, note:'private-fixture-design', furniture:[],
      room:{widthMm:4200, depthMm:3600, wallHeightMm:2600, floorColor:'#b3a894', wallColor:'#f4f0ea'} };
    const saved = await owner.request('PATCH',`/api/projects/${id}`,{ designData:JSON.stringify(design),baseRevision:0 });
    assert.equal(saved.status,200,JSON.stringify(saved.data));
    const read = await owner.request('GET',`/api/projects/${id}`,undefined,{ 'X-Groundwork-Account':'pg-owner' });
    assert.equal(read.status,200); assert.deepEqual(read.data.design,design);
    assert.equal(read.data.accountId,'pg-owner');
    assert.equal(read.cacheControl,'private, no-store');
    const stored = await db.prepare('SELECT design_data FROM projects WHERE id=?').get(id);
    assert(!stored.design_data.includes(design.note));
    const revision = await owner.request('POST',`/api/projects/${id}/revisions`,{ name:'Verified snapshot' });
    assert.equal(revision.status,201,JSON.stringify(revision.data));
    const pdf = Buffer.from('%PDF-1.4\n% isolated review test artifact\n%%EOF\n');
    const dxf = Buffer.from(buildDxf(design));
    const issue = { artifacts:[
      { kind:'pdf', name:'review.pdf', base64:pdf.toString('base64'), sha256:sha256Hex(pdf) },
      { kind:'dxf', name:'review.dxf', base64:dxf.toString('base64'), sha256:sha256Hex(dxf) },
    ] };
    const link = await owner.request('POST',`/api/projects/${id}/share-links`,{ expiresInHours:1, baseRevision:saved.data.revision, issue });
    assert.equal(link.status,201,JSON.stringify(link.data));
    const manifestSha256 = link.data.issue.manifestSha256;
    const anonymous = new Client();
    const shareUrl = `/api/share/${link.data.token}`;
    const publicRead = await anonymous.request('GET',shareUrl);
    assert.equal(publicRead.status,200);
    assert.equal(publicRead.cacheControl,'private, no-store');
    assert.equal(publicRead.data.pinnedRevision,saved.data.revision);
    assert.deepEqual(publicRead.data.issue,link.data.issue);
    const changed = await owner.request('PATCH',`/api/projects/${id}`,{
      designData:JSON.stringify({...design, note:'working revision'}), baseRevision:saved.data.revision,
    });
    assert.equal(changed.status,200,JSON.stringify(changed.data));
    assert.deepEqual((await anonymous.request('GET',shareUrl)).data,publicRead.data);
    const restored = await owner.request('POST',`/api/projects/${id}/revisions/${revision.data.id}/restore`,{baseRevision:changed.data.revision});
    assert.equal(restored.status,200,JSON.stringify(restored.data));
    assert.deepEqual((await anonymous.request('GET',shareUrl)).data,publicRead.data);
    const other = new Client();
    assert.equal((await other.request('POST','/api/auth/login',{ email:'pg-other@example.invalid',password })).status,200);
    assert.equal((await other.request('GET',`/api/projects/${id}`)).status,404);
    const decisionUrl = `${shareUrl}/decision`;
    const approve = { revision:link.data.pinnedRevision, decision:'approved', manifestSha256 };
    assert.equal((await other.request('POST',decisionUrl,approve)).status,403);
    const collaboration = `/api/collaboration/${id}`;
    assert.equal((await other.request('GET',`${collaboration}/items`)).status,404);
    assert.equal((await owner.request('POST',`${collaboration}/members`,{ identifier:'pg-other@example.invalid',role:'viewer' })).status,201);
    assert.equal((await other.request('GET',`${collaboration}/items`)).status,200);
    const artifactRead = await other.request('GET',`${shareUrl}/artifacts/dxf`,undefined,{},true);
    assert.equal(artifactRead.status,200);
    assert.deepEqual(artifactRead.data,dxf);
    assert.equal((await other.request('POST',decisionUrl,{ revision:approve.revision,decision:approve.decision })).data.code,'REVIEW_ISSUE_MISMATCH');
    const decision = await other.request('POST',decisionUrl,approve);
    assert.equal(decision.status,201,JSON.stringify(decision.data));
    assert.deepEqual(decision.data.decision,{ reviewerId:'pg-other',reviewerName:'Reviewer pg-other',revision:approve.revision,decision:'approved',decidedAt:decision.data.decision.decidedAt,manifestSha256 });
    const retried = await other.request('POST',decisionUrl,approve);
    assert.equal(retried.status,200);
    assert.deepEqual(retried.data,decision.data);
    assert.equal((await other.request('POST',decisionUrl,{ ...approve,decision:'changes_requested' })).status,409);
    const readOwn = await other.request('GET',decisionUrl);
    assert.equal(readOwn.status,200);
    assert.equal(readOwn.cacheControl,'private, no-store');
    assert.deepEqual(readOwn.data,{ revision:approve.revision, decision:decision.data.decision, manifestSha256 });
    const linksUrl = `/api/projects/${id}/share-links`;
    assert.equal((await other.request('GET',linksUrl)).status,403);
    const ownerLinks = await owner.request('GET',linksUrl);
    assert.deepEqual(ownerLinks.data.links.find(item => item.id === link.data.id).decisions,[decision.data.decision]);
    // Telemetry can still hold a pooled transaction after an HTTP response.
    // Run each expected failure outside that transaction on PGlite's shared connection.
    await assert.rejects(() => standaloneQuery("UPDATE "+schema+".project_share_decisions SET decision='changes_requested'"), { code: '42501' });
    await assert.rejects(() => standaloneQuery("UPDATE "+schema+".project_share_issues SET dxf_encrypted='different'"), { code: '42501' });
    await assert.rejects(() => standaloneQuery('DELETE FROM '+schema+'.project_share_issues'), { code: '42501' });
    const copied = await other.request('POST',`/api/projects/${id}/duplicate`,{ name:'Personal draft' });
    assert.equal(copied.status,201);
    assert.deepEqual((await other.request('GET',`/api/projects/${copied.data.id}`)).data.design,design);
    assert.equal((await other.request('PATCH',`/api/projects/${id}`,{ name:'Unauthorized change' })).status,403);
    assert.equal((await owner.request('DELETE',`${collaboration}/members/pg-other`)).status,200);
    assert.equal((await other.request('GET',`${collaboration}/items`)).status,404);
    assert.equal((await other.request('GET',decisionUrl)).status,403);
    assert.equal((await other.request('POST',`/api/projects/${id}/duplicate`,{ name:'Second draft' })).status,404);
    assert.equal((await owner.request('DELETE',`/api/projects/${id}/share-links/${link.data.id}`)).status,200);
    const revokedRead = await anonymous.request('GET',shareUrl);
    assert.equal(revokedRead.status,404);
    assert.equal(revokedRead.cacheControl,'private, no-store');
    const retained = await owner.request('GET',`${linksUrl}/${link.data.id}/artifacts/pdf`,undefined,{},true);
    assert.equal(retained.status,200);
    assert.deepEqual(retained.data,pdf);
    const historicalLink = (await owner.request('GET',linksUrl)).data.links.find(item => item.id === link.data.id);
    assert.equal(historicalLink.active,false);
    assert.deepEqual(historicalLink.decisions,[decision.data.decision]);
    const artifacts = new FormData(); artifacts.append('kind','geometry'); artifacts.append('file',new Blob(['{"meshes":[]}'],{type:'application/json'}),'scene.json');
    const upload = await fetch(`${base}/api/projects/${id}/workspaces/artifacts`,{method:'POST',headers:{cookie:[...owner.cookies].map(([k,v])=>`${k}=${v}`).join('; '),'x-csrf-token':owner.csrf},body:artifacts});
    assert.equal(upload.status,201,await upload.text());
    const organization = await owner.request('POST','/api/organizations',{ name:'PostgreSQL review tenant' });
    assert.equal(organization.status,201);
    const orgUrl = `/api/organizations/${organization.data.id}`;
    const bound = await owner.request('POST',`${orgUrl}/projects`,{projectId:id});
    assert.equal(bound.status,200);
    assert.deepEqual((await owner.request('GET',linksUrl)).data,{scope:'organization',links:[]});
    const tenantRevision = (await owner.request('GET',`/api/projects/${id}`)).data.revision;
    const tenantLink = await owner.request('POST',linksUrl,{baseRevision:tenantRevision,issue});
    assert.equal(tenantLink.status,201,JSON.stringify(tenantLink.data));
    assert.equal(tenantLink.data.scope,'organization');
    const tenantShare = `/api/share/${tenantLink.data.token}`;
    const tenantApproval = {revision:tenantRevision,decision:'approved',manifestSha256:tenantLink.data.issue.manifestSha256};
    assert.equal((await anonymous.request('GET',tenantShare)).data.code,'REVIEW_SIGN_IN_REQUIRED');
    assert.equal((await other.request('GET',tenantShare)).status,404);
    assert.equal((await other.request('POST',`${tenantShare}/decision`,tenantApproval)).status,404);
    assert.equal((await owner.request('POST',`${orgUrl}/members`,{identifier:'pg-other@example.invalid',role:'viewer'})).status,201);
    assert.deepEqual((await other.request('GET',tenantShare)).data.issue,tenantLink.data.issue);
    assert.deepEqual((await other.request('GET',`${tenantShare}/artifacts/pdf`,undefined,{},true)).data,pdf);
    assert.equal((await other.request('POST',`${tenantShare}/decision`,tenantApproval)).status,201);
    assert.equal((await owner.request('DELETE',`${orgUrl}/members/pg-other`)).status,200);
    assert.equal((await other.request('GET',`${tenantShare}/artifacts/pdf`)).status,404);
    await assert.rejects(() => standaloneQuery('UPDATE '+schema+'.project_share_links SET organization_id=NULL WHERE id=$1',[tenantLink.data.id]), /organization scope.*cannot be changed/);
    assert.equal((await owner.request('DELETE',`${linksUrl}/${tenantLink.data.id}`)).status,200);
    assert.equal((await owner.request('GET',tenantShare)).status,404);
    assert.deepEqual((await owner.request('GET',`${linksUrl}/${tenantLink.data.id}/artifacts/pdf`,undefined,{},true)).data,pdf);
    if (trial) {
      // These accounts only exist in this in-memory PostgreSQL engine.
      const {study,briefs}=await load('client/src/lib/trial.ts');
      const actors=Array.from({length:10},(_,i)=>({id:'participant-'+i,client:new Client(),model:study(briefs[i%briefs.length])}));
      for (const {id} of actors) await db.prepare(`INSERT INTO users
        (id,email,email_verified,password_salt,password_hash,country,password_changed_at,created_at,updated_at)
        VALUES(?,?,1,?,?,'IN',?,?,?)`).run(id,id+'@example.invalid',hashed.salt,hashed.hash,now(),now(),now());
      await Promise.all(actors.map(async a=>{
        assert.equal((await a.client.request('POST','/api/auth/login',{email:a.id+'@example.invalid',password})).status,200);
        const create=await a.client.request('POST','/api/projects',{name:'Sample '+a.id,projectType:'house'});
        assert.equal(create.status,201);
        a.path='/api/projects/'+create.data.id;
      }));
      const start=performance.now();
      await Promise.all(actors.map(async a=>{
        const save=await a.client.request('PATCH',a.path,{designData:JSON.stringify(a.model),baseRevision:0});
        assert.equal(save.status,200);
      }));
      const saved=performance.now();
      await Promise.all(actors.map(async a=>{
        const read=await a.client.request('GET',a.path);
        assert.equal(read.status,200);
        assert.equal(read.data.accountId,a.id);
        assert.deepEqual(read.data.design,JSON.parse(JSON.stringify(a.model)));
      }));
      const opened=performance.now();
      await Promise.all(actors.map(async (a,i)=>{
        const other=actors[(i+1)%actors.length];
        assert.equal((await a.client.request('GET',other.path)).status,404);
      }));
      console.log(JSON.stringify({environment:'isolated Postgres engine',trialUsers:actors.length,concurrentSavesMs:Math.ceil(saved-start),concurrentReadsMs:Math.ceil(opened-saved),crossAccountDenials:actors.length}));
    }
    const budgets = await load('server/src/providerBudget.ts');
    const permit = await budgets.admitProviderRequest({userId:'pg-owner',kind:'assistant',tokenBudget:1});
    await budgets.releaseProviderPermit(permit);
    assert.equal((await owner.request('GET','/api/audit?limit=10')).status,200);
    assert.equal((await owner.request('POST','/api/admin/backups',{})).status,501);
    assert.equal((await owner.request('POST','/api/auth/logout',{})).status,200);
    assert.equal((await owner.request('GET','/api/auth/me')).status,401);
    console.log('PostgreSQL API checks passed: committed sign-in, encrypted project save/reload, history, personal and organization review issues, tenant isolation, binary upload, provider budget, audit, managed backup response and logout. All data was synthetic.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (database) await (await import('../server/src/telemetry.ts')).drainTelemetry();
    await database?.close(); await engine.close();
    const canonical=fs.realpathSync(directory);
    assert(path.dirname(canonical).toLowerCase()===fs.realpathSync(os.tmpdir()).toLowerCase()&&path.basename(canonical).startsWith('groundwork-postgres-flow-'));
    fs.rmSync(canonical,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
