import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { alert, checkIndependentHealth } from './operational-health.mjs';
import { recordProbe, healthWindow } from './operational-window.mjs';
const origin = 'https://fixture.example';
const day=86400000, now=Date.UTC(2026,11,16);
async function state(t){
  const dir=await mkdtemp(join(tmpdir(),'gw-availability-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('missed probes stay missing, retries do not erase a first failure and today is excluded',async t=>{
  const dir=await state(t);
  const empty=await healthWindow(dir,origin,now);
  assert.equal(empty.missing,2688);
  assert.equal(empty.availability,null);
  let calls=0;
  const report=await checkIndependentHealth({STATE_DIRECTORY:dir,OPS_HEALTH_ORIGIN:origin,OPS_HEALTH_ALLOWED_ORIGINS:origin},{
    request:async()=>Response.json({ok:++calls>1}),now:()=>now-day,wait:async()=>{}
  });
  assert.equal(report.ok,true);
  await recordProbe(dir,origin,now-day+100,true);
  await recordProbe(dir,origin,now,true);
  const result=await healthWindow(dir,origin,now);
  assert.equal(result.daily.length,28);
  assert.equal(result.status,'insufficient_coverage');
  assert.equal(result.missing,2687);
  assert.equal(result.failed,1);
  assert.equal(result.availability,0);
  assert.equal((await healthWindow(dir,'https://other.example',now)).executed,0);
});

test('28-day ledger rolls over and a 14th failure exhausts the error budget',async t=>{
  const dir=await state(t);
  for(let slot=0;slot<2688;slot++) await recordProbe(dir,origin,now-28*day+slot*900000,slot<2675);
  const full=await healthWindow(dir,origin,now);
  assert.equal(full.status,'met');
  assert.equal(full.failed,13);
  assert.equal(full.coverage,1);
  for(let slot=0;slot<96;slot++) await recordProbe(dir,origin,now+slot*900000,slot!==0);
  assert.equal((await healthWindow(dir,origin,now+day)).status,'missed');
  assert.equal((await healthWindow(dir,origin,now+34*day)).executed,0);
  await recordProbe(dir,origin,now+32*day,true);
  await assert.rejects(recordProbe(dir,origin,now,true),/newer/);
  assert.equal((await readdir(dir)).length,29);
});

test('malformed history cannot be counted as success',async t=>{
  const dir=await state(t);
  await recordProbe(dir,origin,now-day,true);
  await writeFile(join(dir,(await readdir(dir))[0]),'{}');
  await assert.rejects(healthWindow(dir,origin,now),/Invalid health ledger/);
});

test('mocked primary absence still routes an independent alert to the configured deputy',async()=>{
  const env={OPS_SEND_ALERTS:'1',MAIL_USER:'test',MAIL_PASS:'test',MAIL_HOST:'example.test',MAIL_FROM:'ops@example.test',
    OPS_ALERT_TO:'primary@example.test',OPS_DEPUTY_TO:'oncall@example.test'};
  const recipients=[];
  const transport=()=>({sendMail:async({to})=>{recipients.push(to); if(to===env.OPS_ALERT_TO) throw Error('simulated');return {accepted:[to]};},close(){}});
  const report={origin,samples:[],reason:'monitor_cadence_gap',checkedAt:new Date(now).toISOString()};
  assert.deepEqual(await alert(report,env,transport),{sent:true,primary:false,deputy:true});
  assert.deepEqual(recipients,[env.OPS_ALERT_TO,env.OPS_DEPUTY_TO]);
  for(const invalid of [env.OPS_ALERT_TO,'a,b@example.test']){
    const fallback=await alert(report,{...env,OPS_DEPUTY_TO:invalid},()=>({
      sendMail:async({to})=>{assert.equal(to,env.OPS_ALERT_TO);return {accepted:[to]};},close(){}
    }));
    assert.equal(fallback.primary,true);
    assert.equal(fallback.reason,'invalid_deputy_configuration');
  }
});
