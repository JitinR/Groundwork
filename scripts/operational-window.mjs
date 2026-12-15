// Single-writer ledger for the independent 15-minute scheduler. Never persist full probe responses.
import { readFile, rename, writeFile, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
const dayMs = 86400000;
const slots = 96;
const file = (dir, origin, day) => join(dir, 'health-' +
  createHash('sha256').update(origin).digest('hex').slice(0,16) + '-' + day%32 + '.json');

async function readDay(dir, origin, day) {
  let data;
  try { data = JSON.parse(await readFile(file(dir, origin, day), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!Number.isSafeInteger(data?.day) || data.day%32 !== day%32 ||
      !Array.isArray(data.values) || data.values.length !== slots ||
      !data.values.every(v => v === null || typeof v === 'boolean')) throw Error('Invalid health ledger');
  return data;
}

export async function recordProbe(dir, origin, started, first) {
  if (!Number.isSafeInteger(started) || started < 0 || typeof first !== 'boolean') throw Error('Invalid probe');
  const day = Math.floor(started/dayMs);
  const slot = Math.floor((started%dayMs)/(dayMs/slots));
  const prior = await readDay(dir,origin,day);
  if (prior?.day > day) throw Error('Refusing to overwrite newer data');
  const data = prior?.day === day ? prior : {day, values:Array(slots).fill(null)};
  if (data.values[slot] !== null) return;
  data.values[slot] = first;
  const path = file(dir,origin,day), temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(data), {flag:'wx',mode:0o600});
    await rename(temp,path);
  } finally { await rm(temp,{force:true}); }
}

export async function healthWindow(dir,origin,now=Date.now()) {
  const end = Math.floor(now/dayMs);
  const daily = [];
  let executed=0, successful=0;
  for (let day=end-28; day<end; day++) {
    const data = await readDay(dir,origin,day);
    const values = data?.day === day ? data.values : [];
    const count = values.filter(x=>x!==null).length;
    const good = values.filter(Boolean).length;
    daily.push({date:new Date(day*dayMs).toISOString().slice(0,10),executed:count,successful:good,failed:count-good,missing:slots-count});
    executed+=count;
    successful+=good;
  }
  const expected = daily.length*slots;
  const coverage = executed/expected;
  const availability = executed ? successful/executed : null;
  const status = coverage < .99 ? 'insufficient_coverage' : availability >= .995 ? 'met' : 'missed';
  return {status,expected,executed,successful,failed:executed-successful,missing:expected-executed,coverage,availability,daily};
}
