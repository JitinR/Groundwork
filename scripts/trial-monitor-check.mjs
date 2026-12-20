// Two isolated browsers exercising the real trial routes with loopback-only fixtures.
import { signInToStudio } from './studio-login.mjs';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import dotenv from 'dotenv';

const {chromium} = await import(pathToFileURL(process.env.GROUNDWORK_PLAYWRIGHT_MODULE).href);
const screenshots = process.env.GROUNDWORK_STUDIO_SCREENSHOTS;
dotenv.config=()=>({parsed:{}});
for (const key of Object.keys(process.env)) if(!['PATH','HOME','TZ','PLAYWRIGHT_BROWSERS_PATH','TMPDIR'].includes(key)) delete process.env[key];
const temp=await mkdtemp(join(tmpdir(),'groundwork-monitor-'));
const email='facilitator@example.test',password='Trial!7'+randomBytes(20).toString('hex');
Object.assign(process.env,{NODE_ENV:'test',GROUNDWORK_TRIAL:'1',BIND_HOST:'127.0.0.1',GROUNDWORK_DATA_DIR:temp,
  PAYMENTS_MODE:'disabled',DATABASE_PROVIDER:'sqlite',MAIL_PROVIDER:'console',GROUNDWORK_DEV_OTP:'1',
  MASTER_KEY:randomBytes(32).toString('base64'),
  GROUNDWORK_TRIAL_MONITOR_OWNER_SHA256:createHash('sha256').update(email).digest('hex')});
console.info=console.log=()=>{};
const {app}=await import('../server/dist/index.js');
const {db}=await import('../server/dist/db.js');
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const baseURL='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const results=[];
async function fresh(){
  const ctx=await browser.newContext({baseURL,reducedMotion:'reduce',serviceWorkers:'block'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',()=>results.push('page error'));
  return page;
}
const button=(page,name)=>page.getByRole('button',{name,exact:true});
try {
  const setup=await browser.newContext({baseURL});
  const response=await setup.request.post('/api/auth/signup',{data:{email,password,confirmPassword:password}});
  assert.equal(response.status(),201);
  assert.equal((await setup.request.post('/api/auth/verify-email',{data:{email,code:(await response.json()).devOtp}})).status(),200);
  await setup.close();
  const host=await fresh(),guest=await fresh();
  await host.goto('/trial/monitor');
  await signInToStudio(host,baseURL,'/trial/monitor',{email,password});
  await button(host,'Start session').click();
  const link=await host.getByLabel(/Participant link/).inputValue();
  assert.equal(new URL(link).origin,baseURL);
  assert.match(new URL(link).hash,/^#group=[a-f0-9]{32}$/);
  const events=[];
  guest.on('request',r=>{
    if(r.url().endsWith('/trial-monitor/pulse'))events.push(r.postDataJSON());
  });
  await guest.goto(link);
  await signInToStudio(guest,baseURL,link.slice(baseURL.length),{otp:true});
  assert.equal((await guest.request.get('/api/trial-monitor/summary')).status(),403);
  await button(guest,'Join monitored session').click();
  await button(guest,'Open study').click();
  await button(guest,'Continue drawing').click();
  const summary=async()=> (await (await host.request.get('/api/trial-monitor/summary')).json()).run;
  const until=async predicate=>{
    for(let attempt=0;attempt<60;attempt++){
      const before=await summary();
      if (predicate(before))return;
      await new Promise(done=>setTimeout(done,100));
    }
    throw Error('Monitor did not reach expected state');
  };
  await until(state=>state.visible===1 && state.working===0);
  await button(guest,'New room').click();
  await button(guest,'Create room').click();
  await until(state=>state.working===1 && state.activeEditors===1 && state.fresh===1);
  await host.reload();
  await host.getByRole('progressbar',{name:'Active editors signed in after start'}).waitFor();
  assert.equal(await host.locator('.tm-primary progress').getAttribute('value'),'1');
  for (const width of [1366,390]){
    await host.setViewportSize({width,height:900});
    assert.equal(await host.evaluate(()=>document.querySelector('.tm').scrollWidth>innerWidth),false);
    await host.waitForFunction(()=>document.querySelector('#tm-url')?.getBoundingClientRect().width > 220);
    if (screenshots) await host.screenshot({path:join(screenshots,'monitor-'+width+'.png')});
  }
  const [download]=await Promise.all([host.waitForEvent('download'),button(host,'Download counts').click()]);
  const report=JSON.parse(await readFile(await download.path(),'utf8'));
  assert.equal(report.working,1);
  assert.ok(!('group' in report)&&!JSON.stringify(report).includes('@'));
  assert.ok(events.every(e=>Object.keys(e).sort().join(',')==='event,group'));
  await button(guest,'Sign out').click();
  await button(guest,'Clear practice & sign out').click();
  await guest.waitForURL('**/login');
  await until(state=>state.signedIn===0&&state.working===0&&state.departed===1);
  await button(host,'End session').click();
  await button(host,'End and clear').click();
  await button(host,'Start session').waitFor();
  assert.equal(await summary(),null);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM operational_state WHERE key LIKE 'trial.watch.%'").get()).n,0);
  assert.deepEqual(results,[]);
  process.stdout.write('PASS private dashboard, opt-in, OTP, visible vs edit, narrow desktop window, export, sign-out and deletion\n');
} finally{
  await browser.close();
  await new Promise(done=>server.close(done));
  await (await import('../server/dist/telemetry.js')).drainTelemetry();
  await db.close();
  await rm(temp,{recursive:true,force:true});
}
