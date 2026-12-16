import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyBackup } from './backup-verify.mjs';

// The restore runner should receive only the archive key and an empty
// loopback database. It must not be able to connect to the source service.
export function recoveryEvidence(result, now, elapsedMs) {
  const snapshot = Date.parse(result.snapshotAt);
  const sealed = Date.parse(result.createdAt);
  if (!result.ok || !result.authenticated || !result.restored ||
      !Number.isInteger(result.tables) || result.tables <= 0 ||
      ![now, snapshot, sealed, elapsedMs].every(Number.isFinite) ||
      elapsedMs < 0 || snapshot > sealed || sealed > now + 60000)
    throw new Error('Incomplete or inconsistent recovery evidence');
  const snapshotAgeMs = Math.max(0, now - snapshot);
  return {
    ok: snapshotAgeMs <= 86400000 && elapsedMs <= 14400000,
    scope: 'database rehearsal only', snapshotAt: result.snapshotAt, snapshotAgeMs,
    verifiedAt: new Date(now).toISOString(), restoredTables: result.tables,
    restoreMs: Math.ceil(elapsedMs), applicationReopenVerified: false
  };
}

export async function rehearse(directory, env = process.env) {
  if (!directory || env.BACKUP_DATABASE_URL || env.DATABASE_URL || env.MASTER_KEY || env.PREVIOUS_MASTER_KEY ||
      !env.BACKUP_RESTORE_DATABASE_URL || env.BACKUP_RESTORE_ACK !== 'restore-into-empty-isolated-database')
    throw new Error('Require isolated restore configuration and no source or application credentials');
  const entries = await readdir(directory, {withFileTypes:true});
  const file = entries.find(e => e.isFile() && /^groundwork-[0-9TZ-]+\.gwb$/.test(e.name));
  if (entries.length !== 2 || !file || !entries.some(e => e.isFile() && e.name === file.name+'.manifest.gwb'))
    throw new Error('Expected exactly one matched encrypted archive pair');
  const start = performance.now();
  const result = await verifyBackup(join(directory, file.name), env);
  return recoveryEvidence(result, Date.now(), performance.now()-start);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  rehearse(process.argv[2]).then(evidence => {
    console.log(JSON.stringify(evidence));
    if (!evidence.ok) process.exitCode = 1;
  }).catch(() => {
    console.error('Recovery rehearsal failed. Inspect isolated target, archive and configuration privately.');
    process.exitCode = 1;
  });
}
