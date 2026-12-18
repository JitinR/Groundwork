// Run from the repository root after building the client/server and generating IFC fixtures.
// Uses the same Playwright installation and disposable sign-in as the trial browser checks.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { signInToStudio } from "./studio-login.mjs";

const { chromium } = await import(process.env.GROUNDWORK_PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.GROUNDWORK_PLAYWRIGHT_MODULE).href : "playwright");
const model = await readFile("artifacts/ifc-interop/two-storey-home-r1.ifc", "utf8");
const temp = await mkdtemp(join(tmpdir(), "groundwork-acceptance-"));
dotenv.config = () => ({ parsed: {} });
for (const key of Object.keys(process.env)) {
  if (!["PATH","HOME","TZ","PLAYWRIGHT_BROWSERS_PATH","TMPDIR"].includes(key)) delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV:"test", GROUNDWORK_TRIAL:"1", BIND_HOST:"127.0.0.1", GROUNDWORK_DATA_DIR:temp,
  GROUNDWORK_DEV_OTP:"1", MAIL_PROVIDER:"console", DATABASE_PROVIDER:"sqlite",
  PAYMENTS_MODE:"disabled", MASTER_KEY:randomBytes(32).toString("base64")
});
console.log = console.info = () => {};
const { app } = await import("../server/dist/index.js");
const { db } = await import("../server/dist/db.js");
const server = app.listen(0,"127.0.0.1");
await once(server,"listening");
const baseURL = "http://127.0.0.1:" + server.address().port;
let browser;
const checks = [];
try {
  browser = await chromium.launch({ args:["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ baseURL, serviceWorkers:"block", reducedMotion:"reduce",
    viewport:{width:1440,height:980}, hasTouch:true });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = name => page.getByRole("button", {name,exact:typeof name === "string"}).first();
  const click = name => button(name).click();
  const field = name => page.getByLabel(name, {exact:true}).first();
  const output = async name => {
    const [file] = await Promise.all([page.waitForEvent("download"),click(name)]);
    return readFile(await file.path(),"utf8");
  };
  const entry = async (name,value) => {
    await field(name).fill(value);
    await field(name).press("Enter");
  };
  await page.goto("/trial");
  await signInToStudio(page,baseURL,"/trial",{otp:true});
  await page.goto("/exchange");
  const insert = async source => {
    await page.locator('input[accept=".ifc"]').setInputFiles({
      name:"test.ifc",mimeType:"application/x-step",buffer:Buffer.from(source)
    });
    await field("IDS XML").waitFor();
  };
  const validate = async requirements => {
    const ids = '<ids xmlns="http://standards.buildingsmart.org/IDS"><specifications>' +
      '<specification name="Wall test" ifcVersion="IFC4"><applicability minOccurs="1" maxOccurs="unbounded">' +
      '<entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>' +
      '<requirements>'+requirements+'</requirements></specification></specifications></ids>';
    await field("IDS XML").fill(ids);
    await click("Check supported IDS requirements");
    return JSON.parse(await output("Export report"));
  };
  const name = '<attribute cardinality="required"><name><simpleValue>Name</simpleValue></name></attribute>';
  await insert(model);
  const named = await validate(name);
  assert.equal(named.status,"pass");
  assert.equal(named.checkedProducts,6);
  assert.ok(named.metadataNotices.length);
  const missingProperty = await validate('<property><propertySet><simpleValue>Pset_WallCommon</simpleValue></propertySet>' +
    '<baseName><simpleValue>FireRating</simpleValue></baseName></property>');
  assert.equal(missingProperty.status,"incomplete");
  assert.match(missingProperty.findings[0].message,/metadata/i);
  await page.reload();
  await insert(model.replace(",'North wall',",",$,"));
  const absent = await validate(name);
  assert.equal(absent.status,"fail");
  assert.equal(absent.findings.filter(f => f.status === "fail").length,1);
  checks.push("IDS named, absent and unsupported cases");

  await page.goto("/dashboard");
  await click("New project");
  await field("Project name").fill("Local verification");
  await page.locator(".studio-type-option").filter({hasText:"House & Interiors"}).click();
  await click("Create & open");
  await click("Create measured room plan");
  const west = page.locator(".cad-object-select").filter({hasText:"West perimeter wall"}).first();
  await west.click();
  const saved = page.waitForResponse(r => r.url().includes("/api/projects/") &&
    ["PUT","PATCH"].includes(r.request().method()) && r.ok() &&
    r.request().postData()?.includes("0.45"));
  await click("+ Add window");
  await entry("Sill m","0.45");
  await saved;
  await page.getByText("Saved to project",{exact:true}).waitFor();
  await page.reload();
  await west.click();
  await page.locator(".cad-opening").waitFor();
  assert.equal(await page.getByRole("combobox", {name:"Opening type",exact:true}).inputValue(),"window");
  assert.equal(await field("Sill m").inputValue(),"0.45");
  await click("Open documentation and export options");
  const exported = await output("Download IFC STEP");
  assert.match(exported,/=IFCWINDOW\(/);
  checks.push("Window type and sill persisted across reload and IFC exported");

  await page.goto("/dashboard");
  await click("Duplicate");
  assert.ok(await button("Create & open").isDisabled());
  await click("Archive Local verification");
  await page.getByRole("dialog").getByText(/Free plan/).waitFor({state:"hidden"});
  assert.ok(await button("Create & open").isEnabled());
  await click("Cancel");
  await click("New project");
  await field("Project name").fill("Road verification");
  await page.locator(".studio-type-option").filter({hasText:"Highway"}).click();
  await click("Create & open");
  await click("Project modules");
  await click(/^2\s*Design/);
  const lanes=field("Lanes");
  for (const [count,area] of [[4,20800],[5,23600],[6,26400]]) {
    await lanes.fill(String(count));
    await lanes.press("Tab");
    assert.equal(await lanes.evaluate(n => n.validationMessage),"");
    await click(/^3\s*Takeoff/);
    const csv = await output(/Download BOQ/i);
    assert.ok(csv.includes('"Subgrade preparation","'+area+'","m²","Formation area'));
    await click(/^2\s*Design/);
  }
  checks.push("Free allowance and four, five, six lane BOQs");
  await click("Measure");
  const overlay = page.locator('[data-scene="infra"] svg[aria-label^="Measure horizontal"]');
  await overlay.tap({position:{x:190,y:220}});
  await overlay.tap({position:{x:340,y:280}});
  const label = page.locator('[data-scene="infra"] output');
  assert.match(await label.innerText(),/^Horizontal distance [\d.]+ m$/);
  await overlay.press("Escape");
  assert.match(await label.innerText(),/choose two points/);
  checks.push("Touch measure and keyboard cancellation");
  assert.deepEqual(errors,[]);
  process.stdout.write(JSON.stringify({checks,errors},null,2)+"\n");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await db.close();
  await rm(temp,{recursive:true,force:true});
}
