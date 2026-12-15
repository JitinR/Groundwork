// Native PostgreSQL drill against synthetic data, never a hosted database.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { connection } from './backup-common.mjs';
import { exportBackup, verifyExportPrivileges } from './backup-export.mjs';
import { rehearse } from './backup-rehearse.mjs';
import { verifyBackup } from './backup-verify.mjs';
import { sha256Hex } from '../server/src/crypto.ts';
import { POSTGRES_SCHEMA_VERSION, postgresMigrationSql } from '../server/src/postgresDatabase.ts';
import { buildSavedReviewFiles, encodeDrawingIssue } from '../client/src/lib/reviewPackage.ts';
import { defaultDesign } from '../client/src/types.ts';

const ownerId = 'backup-fixture';
const reviewerId = 'backup-fixture-reviewer';
const organizationId = 'backup-fixture-organization';
const projectId = 'backup-fixture-project';
const linkId = 'backup-fixture-link';
const tokenHash = sha256Hex(linkId);
const revision = 2;
const identity = { projectId, linkId, revision, organizationId };
const issuedAt = Math.floor(Date.now() / 1000);
const decidedAt = issuedAt + 1;
const expiresAt = issuedAt + 3600;

async function createReviewFixture(directory) {
  // The production codecs use a synthetic application key. The archive tools
  // receive their separate key and configuration through explicit arguments.
  Object.assign(process.env, {
    NODE_ENV: 'test', BIND_HOST: '127.0.0.1', PAYMENTS_MODE: 'demo', GROUNDWORK_DATA_DIR: directory,
    DATABASE_PROVIDER: 'sqlite', DATABASE_URL: '', SUPABASE_DB_URL: '', DATABASE_SSL_CA_FILE: '',
    DATABASE_POOL_MAX: '5', GROUNDWORK_SERVERLESS: '', VERCEL: '',
    MASTER_KEY: randomBytes(32).toString('base64'), PREVIOUS_MASTER_KEY: '', MAIL_PROVIDER: 'console', GROUNDWORK_DEV_OTP: '1',
  });
  const [snapshots, issues] = await Promise.all([
    import('../server/src/projectShareSnapshot.ts'), import('../server/src/projectReviewIssue.ts'),
  ]);
  const design = defaultDesign();
  Object.assign(design.room, { widthMm: 9144, depthMm: 9144 });
  const snapshot = { name: 'Measured apartment', projectType: 'house', widthMm: 9144, depthMm: 9144,
    createdAt: issuedAt - 1, updatedAt: issuedAt, hasPhoto: false, design };
  assert.ok(snapshots.isReviewableSavedDesign(design, snapshot.projectType));
  const review = await buildSavedReviewFiles({ ...snapshot, revision }, 'measured-apartment');
  const input = await encodeDrawingIssue(review);
  const captured = issues.captureReviewIssue(input, identity);
  assert.ok(captured, 'The application must accept the issued backup fixture');
  const issuedBytes = new Map(input.artifacts.map(({ kind, base64 }) => [kind, Buffer.from(base64, 'base64')]));
  const pinnedProject = snapshots.sealShareSnapshot({ ...snapshot, issueManifestSha256: captured.issue.manifestSha256 }, identity);
  return { pinnedProject, snapshot, captured, issuedBytes, issues };
}

async function seedPinnedReview(client, fixture) {
  const { pinnedProject, captured } = fixture;
  for (const id of [ownerId, reviewerId]) {
    await client.query(`INSERT INTO groundwork.users
      (id,email,password_salt,password_hash,password_changed_at,created_at,updated_at)
      VALUES ($1,$2,'synthetic-salt','synthetic-hash',1,1,1)`, [id, `${id}@example.test`]);
  }
  await client.query(`INSERT INTO groundwork.organizations (id,name,created_by,seat_limit,created_at,updated_at)
    VALUES ($1,'Recovered design practice',$2,5,1,1)`, [organizationId, ownerId]);
  await client.query(`INSERT INTO groundwork.organization_members (organization_id,user_id,role,created_at)
    VALUES ($1,$2,'owner',1), ($1,$3,'viewer',1)`, [organizationId, ownerId, reviewerId]);
  await client.query(`INSERT INTO groundwork.projects (id,user_id,organization_id,name,revision,created_at,updated_at)
    VALUES ($1,$2,$3,'Working apartment',3,1,3)`, [projectId, ownerId, organizationId]);
  await client.query(`INSERT INTO groundwork.project_share_links
    (id,project_id,user_id,token_hash,expires_at,created_at,pinned_revision,pinned_project,organization_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [linkId, projectId, ownerId, tokenHash, expiresAt, issuedAt, revision, pinnedProject, organizationId]);
  await client.query('SET ROLE groundwork_runtime');
  try {
    await client.query(`INSERT INTO groundwork.project_share_issues
      (link_id,manifest_sha256,manifest_json,pdf_encrypted,dxf_encrypted) VALUES ($1,$2,$3,$4,$5)`,
    [linkId, captured.issue.manifestSha256, captured.manifestJson, captured.pdfEncrypted, captured.dxfEncrypted]);
    await client.query(`INSERT INTO groundwork.project_share_decisions
      (link_id,actor_id,actor_name,revision,decision,decided_at,manifest_sha256)
      VALUES ($1,$2,'Synthetic reviewer',$3,'approved',$4,$5)`, [linkId, reviewerId, revision, decidedAt, captured.issue.manifestSha256]);
    await assertPinnedReview(client, fixture);
    await assert.rejects(client.query(`UPDATE groundwork.project_share_decisions
      SET decision='changes_requested' WHERE link_id=$1`, [linkId]), { code: '42501' });
    await assert.rejects(client.query('UPDATE groundwork.project_share_issues SET manifest_json=$2 WHERE link_id=$1',
      [linkId, '{}']), { code: '42501' });
    await assert.rejects(client.query('UPDATE groundwork.project_share_links SET organization_id=NULL WHERE id=$1',
      [linkId]), /organization scope.*cannot be changed/);
  } finally {
    await client.query('RESET ROLE');
  }
}

async function assertPinnedReview(client, fixture) {
  const { pinnedProject, snapshot, captured, issuedBytes, issues } = fixture;
  const { rows: [row] } = await client.query(`SELECT p.revision::integer AS current_revision,
    p.organization_id AS project_organization_id, l.organization_id AS link_organization_id, member.role AS reviewer_role,
    l.pinned_revision::integer AS pinned_revision, l.pinned_project, l.token_hash, l.expires_at::text, l.revoked_at,
    d.actor_id, d.actor_name, d.revision::integer AS decision_revision, d.decision, d.decided_at::text,
    d.manifest_sha256 AS decision_manifest_sha256, i.manifest_sha256, i.manifest_json, i.pdf_encrypted, i.dxf_encrypted
    FROM groundwork.project_share_links l
    JOIN groundwork.projects p ON p.id=l.project_id
    JOIN groundwork.project_share_decisions d ON d.link_id=l.id
    JOIN groundwork.project_share_issues i ON i.link_id=l.id
    JOIN groundwork.organization_members member ON member.organization_id=l.organization_id AND member.user_id=d.actor_id
    WHERE l.id=$1`, [linkId]);
  assert.deepEqual(row, {
    current_revision: 3, project_organization_id: organizationId, link_organization_id: organizationId, reviewer_role: 'viewer',
    pinned_revision: revision, pinned_project: pinnedProject,
    token_hash: tokenHash, expires_at: String(expiresAt), revoked_at: null,
    actor_id: reviewerId, actor_name: 'Synthetic reviewer', decision_revision: revision,
    decision: 'approved', decided_at: String(decidedAt),
    decision_manifest_sha256: captured.issue.manifestSha256,
    manifest_sha256: captured.issue.manifestSha256, manifest_json: captured.manifestJson,
    pdf_encrypted: captured.pdfEncrypted, dxf_encrypted: captured.dxfEncrypted,
  });
  const opened = issues.openPinnedReview(row.pinned_project, row, identity);
  assert.deepEqual(opened, { snapshot, issue: captured.issue });
  const { issue } = opened;
  assert.deepEqual(issues.openReviewArtifact(row.pdf_encrypted, identity, issue, 'pdf'), issuedBytes.get('pdf'));
  assert.deepEqual(issues.openReviewArtifact(row.dxf_encrypted, identity, issue, 'dxf'), issuedBytes.get('dxf'));
}

const sourceUrl = process.env.OPERATIONS_POSTGRES_TEST_URL;
const restoreUrl = process.env.OPERATIONS_POSTGRES_RESTORE_URL;
const host = new URL(sourceUrl).host;
const source = connection(sourceUrl, host, { restore: true }).client;
const target = connection(restoreUrl, host, { restore: true }).client;
assert.notEqual(decodeURIComponent(new URL(sourceUrl).pathname), decodeURIComponent(new URL(restoreUrl).pathname),
  'The synthetic backup source and restore target must be separate databases');
const directory = await mkdtemp(join(tmpdir(), 'groundwork-backup-drill-'));
try {
  await source.connect(); await target.connect();
  const { rows: [sourceSchema] } = await source.query("SELECT to_regnamespace('groundwork') AS name");
  assert.equal(sourceSchema.name, null, 'The synthetic backup source must not contain a Groundwork schema');
  await source.query(await postgresMigrationSql());
  const marker = await source.query('SELECT version FROM groundwork.schema_migrations WHERE version=$1', [POSTGRES_SCHEMA_VERSION]);
  assert.equal(marker.rowCount, 1, 'The drill must use the current application migration');
  const fixture = await createReviewFixture(directory);
  await seedPinnedReview(source, fixture);
  await source.query("CREATE TABLE groundwork.backup_fingerprint_fixture(id int PRIMARY KEY, value double precision, bytes bytea, happened_at timestamptz); INSERT INTO groundwork.backup_fingerprint_fixture VALUES (1,1.2345678901234567,decode('0001ff5c','hex'),'2026-10-23T12:34:56.123456Z'); ALTER TABLE groundwork.backup_fingerprint_fixture ENABLE ROW LEVEL SECURITY");
  await source.query(await readFile('scripts/backup-role.sql', 'utf8'));
  await source.query("CREATE ROLE groundwork_backup_fixture LOGIN PASSWORD 'synthetic-ci-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE groundwork_backup_export");
  await source.query("ALTER ROLE groundwork_backup_fixture SET extra_float_digits=0");
  await source.query("ALTER ROLE groundwork_backup_fixture SET bytea_output='escape'");
  await source.query("ALTER ROLE groundwork_backup_fixture SET TimeZone='America/New_York'");
  const exportUrl = new URL(sourceUrl); exportUrl.username = 'groundwork_backup_fixture'; exportUrl.password = 'synthetic-ci-only';
  const backup = connection(exportUrl.toString(), host).client;
  await backup.connect();
  try {
    await verifyExportPrivileges(backup);
    const { rows: [permission] } = await backup.query("SELECT has_table_privilege(current_user,'groundwork.users','INSERT, UPDATE, DELETE, TRUNCATE') AS can_write");
    assert.equal(permission.can_write, false);
    await assertPinnedReview(backup, fixture);
    await assert.rejects(backup.query(`UPDATE groundwork.project_share_decisions
      SET decision='changes_requested' WHERE link_id=$1`, [linkId]), { code: '42501' });
    await source.query("GRANT groundwork_runtime TO groundwork_backup_fixture");
    await assert.rejects(verifyExportPrivileges(backup), /dedicated export role/);
    await source.query("REVOKE groundwork_runtime FROM groundwork_backup_fixture");
    await source.query("DROP POLICY groundwork_backup_select ON groundwork.project_share_issues");
    await assert.rejects(verifyExportPrivileges(backup), /full SELECT coverage/);
    await source.query(await readFile('scripts/backup-role.sql', 'utf8'));
  } finally { await backup.end(); }
  const env = { BACKUP_EXPORT_ACK: 'read-only-groundwork-export', BACKUP_DATABASE_URL: exportUrl.toString(), BACKUP_ALLOWED_HOST: host, BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), BACKUP_OUTPUT_DIR: join(directory, 'sealed'), BACKUP_RESTORE_DATABASE_URL: restoreUrl, BACKUP_RESTORE_ALLOWED_HOST: host, BACKUP_RESTORE_ACK: 'restore-into-empty-isolated-database' };
  const exportStarted = performance.now();
  const exported = await exportBackup(env);
  const exportMs = Math.round(performance.now() - exportStarted);
  assert.equal((await verifyBackup(exported.archive, { BACKUP_ENCRYPTION_KEY: env.BACKUP_ENCRYPTION_KEY })).restored, false);
  const restoreStarted = performance.now();
  const { BACKUP_DATABASE_URL, ...restoreOnly } = env;
  assert.ok(BACKUP_DATABASE_URL);
  const drill = await rehearse(env.BACKUP_OUTPUT_DIR, restoreOnly);
  assert.equal(drill.ok, true);
  const verified = { restored: drill.ok, tables: drill.restoredTables };
  const restoreMs = Math.round(performance.now() - restoreStarted);
  assert.equal(verified.restored, true);
  await assert.rejects(verifyBackup(exported.archive, env), /empty/);
  await assertPinnedReview(target, fixture);
  const { rows: restoredAccess } = await target.query(`SELECT relname, relrowsecurity,
    has_table_privilege('groundwork_runtime', oid, 'SELECT') AS runtime_grant
    FROM pg_class WHERE oid IN ('groundwork.project_share_decisions'::regclass, 'groundwork.project_share_issues'::regclass)
    ORDER BY relname`);
  assert.deepEqual(restoredAccess, [
    { relname: 'project_share_decisions', relrowsecurity: true, runtime_grant: false },
    { relname: 'project_share_issues', relrowsecurity: true, runtime_grant: false },
  ]);
  console.log(JSON.stringify({ ok: true, synthetic: true, snapshotAgeMs: drill.snapshotAgeMs, schemaVersion: POSTGRES_SCHEMA_VERSION,
    restoredTables: verified.tables, pinnedReviewRestored: true, issuedArtifactsRestored: 2, exportMs, restoreMs }));
} finally { await source.end(); await target.end(); await rm(directory, { recursive: true, force: true }); }
