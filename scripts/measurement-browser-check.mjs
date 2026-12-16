// Local measurements use a verified account. --live-readonly checks signed-out entry only.
import assert from 'node:assert/strict';
import { requireStudioLogin, signInToStudio } from './studio-login.mjs';
import { randomBytes } from 'node:crypto';
import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const playwrightEntry = process.env.GROUNDWORK_PLAYWRIGHT_MODULE;
if (!playwrightEntry) throw new Error('Set GROUNDWORK_PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
const live = process.argv.includes("--live-readonly");
const evidenceFile=process.env.GROUNDWORK_REVIEW_EVIDENCE;
async function writeEvidence(path, data) {
  if (!path) return;
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(path, JSON.stringify({ environment: live ? 'production-guest' : 'loopback', synthetic: true, ...data }, null, 2) + '\n');
}

const { chromium, webkit } = await import(pathToFileURL(resolve(playwrightEntry)).href);
let directory, server;
let baseURL = "https://groundwork-phi-two.vercel.app";
if (!live) {
directory = await mkdtemp(join(tmpdir(), 'groundwork-review-browser-'));
Object.assign(process.env, {
  DATABASE_PROVIDER: 'sqlite', DATABASE_URL: '', NODE_ENV: 'development',
  GROUNDWORK_DATA_DIR: directory, HOSTING_MODE: '', VERCEL: '', BIND_HOST: '127.0.0.1',
  MASTER_KEY: randomBytes(32).toString('base64'), GROUNDWORK_DEV_OTP: '1', MAIL_PROVIDER: 'console', PAYMENTS_MODE: 'demo',
});
delete process.env.DB_PATH;
delete process.env.PREVIOUS_MASTER_KEY;
const { app } = await import(pathToFileURL(resolve('server/dist/index.js')).href);
server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
baseURL = `http://127.0.0.1:${server.address().port}`;
}
const results = [];
const views = [];

try {
  for (const engine of [chromium, webkit]) {
    if (process.env.GROUNDWORK_REVIEW_ENGINE && process.env.GROUNDWORK_REVIEW_ENGINE !== engine.name()) continue;
    const browser = await engine.launch(engine.name() === 'chromium' ? { args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } : {});
    try {
      const generated = process.env.GROUNDWORK_GAN_CASES;
      const cases = generated ? JSON.parse(await readFile(generated,"utf8")).cases : Array.from({length:24}, (_,i)=>({
        width: [320,390,760,768,899,900,1280,1024][i%8], length: (1201+i*137)/1000
      }));
      assert.equal(cases.length,24);
      assert.ok(cases.every(c=>Number.isInteger(c.width) && c.width>=320 && c.width<=1280 && Number.isFinite(c.length) && c.length>0 && c.length<=10));
      const guest = await browser.newContext({baseURL, viewport:{width:1280,height:720}, acceptDownloads:true});
      if (live) await guest.route("**/*", route => ["GET","HEAD"].includes(route.request().method()) ? route.continue() : route.abort());
      const page = await guest.newPage();
      page.setDefaultTimeout(15000);
      const btn = name => page.getByRole('button',{name,exact:true});
      const panel = name => page.getByRole('complementary',{name,exact:true});
      const model = panel("Model explorer");
      const props = panel("Contextual inspector");
      const length = page.getByRole("spinbutton",{name:"Length m",exact:true});
      if (live) {
        for (const path of ["/design", "/design?device=shared", "/trial"]) {
          await page.goto(path);
          await requireStudioLogin(page);
          results.push({engine:engine.name(),path,requiresLogin:true});
        }
        await guest.close();
        continue;
      }
      await page.goto("/design");
      await signInToStudio(page,baseURL,"/design");
      await model.waitFor();
      await props.waitFor();
      await model.getByText('Interior partition',{exact:true}).click();
      const checkLabels = async (unit,value)=>{
        await page.getByLabel('Display units',{exact:true}).selectOption(unit);
        const badges=page.locator('[data-cad-dimension]:visible');
        await page.waitForFunction(()=>document.querySelector('[data-cad-dimension="x"]')?.offsetWidth>0, null,{timeout:4500});
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
        const labels=await badges.evaluateAll(nodes=>nodes.map(n=>({
          text:n.innerText, name:n.getAttribute('aria-label'), rect:n.getBoundingClientRect().toJSON()
        })));
        assert.equal(labels.length,3);
        assert.equal(labels[0].text.split(' ').at(-1),unit,labels[0].text);
        assert.equal(Number(labels[0].text.split(' ')[1]),Number((value*({mm:1000,ft:1/.3048,m:1})[unit]).toFixed(4)));
        const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
        for(const {rect:a,text,name} of labels){
          assert.ok(a.left>=0&&a.right<=viewport.width&&a.top>=0&&a.bottom<=viewport.height,JSON.stringify({viewport,a,text}));
          assert.ok(name.includes(text.split(' ')[1])&&text.endsWith(unit));
          for(const {rect:b} of labels) if(a!==b)assert.ok(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top,'Labels overlap '+JSON.stringify(labels));
        }
      };
      if(engine.name()==='chromium') {
        await checkLabels('ft',3.76);
        assert.equal(await page.getByRole("spinbutton",{name:"Length ft",exact:true}).inputValue(),"12.336");
      }
      if (engine.name()==="chromium") {
        for(let cycle=0;cycle<10;cycle++) for(const unit of ["mm","ft","m"]) await checkLabels(unit,3.76);
        assert.equal(await length.inputValue(),"3.76");
        assert.ok(await page.getByRole("button",{name:/Undo/}).first().isDisabled());
      }
      const widths = [390, 320, 760, 768, 899, 900, 1280, 390];
      const checkZoom = async view => {
        // Emulate desktop page zoom by doubling DPR and halving the layout viewport.
        const session = await guest.newCDPSession(page);
        for(const width of new Set(widths)){
          await session.send("Emulation.setDeviceMetricsOverride",{width:Math.floor(width/2),height:422,deviceScaleFactor:2,mobile:false});
          assert.equal(await page.evaluate(()=>devicePixelRatio),2);
          await checkLabels("ft",3.76);
          views.push({width,view,emulatedZoom:2});
        }
        await session.send("Emulation.clearDeviceMetricsOverride");
        await session.detach();
        await page.setViewportSize({width:1280,height:720});
      };
      if(engine.name()==="chromium") await checkZoom("3D");
      for (const width of widths) {
        await page.setViewportSize({width, height:844});
        if(engine.name()==='chromium') {
          await checkLabels(width%2?'ft':'mm',3.76);
          views.push({width,view:"3D"});
        }
        if (width < 900) {
          await model.waitFor({state:'hidden'});
          await props.waitFor({state:'hidden'});
        } else await props.waitFor();
        for (const name of ['Toggle model explorer','Toggle properties inspector']) {
          const box = await btn(name).boundingBox();
          assert.ok(box && box.x >= 0 && box.x + box.width <= width + .1, name + " clipped at " + width);
        }
      }
      if (engine.name()==="chromium") {
        await btn("Guided mode").click();
        await btn("Plan").click();
        await checkZoom("plan");
        for (const width of widths) {
          await page.setViewportSize({width,height:844});
          await checkLabels("ft",3.76);
          views.push({width,view:"plan"});
        }
      }
      await page.reload();
      await btn('Guided mode').click();
      await btn('Plan').click();
      await btn("Toggle model explorer").click();
      await model.getByText("Interior partition",{exact:true}).click();
      await props.waitFor();
      let previous = await length.inputValue();
      for(const item of cases) {
        console.log(engine.name(), item);
        await page.setViewportSize({width:item.width,height:844});
        await page.evaluate(() => new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
        if(!await props.isVisible()) await btn('Toggle properties inspector').click();
        await props.waitFor();
        await length.scrollIntoViewIfNeeded();
        const box = await length.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= item.width + .1,'Length field clipped');
        assert.equal(await length.inputValue(),previous);
        await length.fill(String(-item.length));
        await length.press('Enter');
        assert.equal(await length.inputValue(),previous);
        await length.fill(String(item.length));
        await length.press('Enter');
        await length.blur();
        assert.equal(await length.inputValue(),String(item.length));
        if(engine.name()==='chromium'){
          await checkLabels('ft',item.length);
          await checkLabels('mm',item.length);
          await checkLabels('m',item.length);
        }
        previous=String(item.length);
        results.push({engine:engine.name(),...item,badgesChecked:engine.name()==='chromium',rejectedNegative:true,committed:true});
      }
      await guest.close();
    } finally { await browser.close(); }
  }
  assert.ok(results.length > 0, 'Select a supported browser.');
  if(!live && process.env.GROUNDWORK_REVIEW_ENGINE !== 'webkit') assert.equal(views.filter(v=>v.emulatedZoom===2).length,14);
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  if (directory) await rm(directory, { recursive: true, force: true });
  await writeEvidence(evidenceFile, { views, results });
}
