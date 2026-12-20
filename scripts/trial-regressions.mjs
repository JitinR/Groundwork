import { readFile } from "node:fs/promises";
import assert from 'node:assert/strict';

// insertText exercises what the browser inserts from a paste, including its
// native maxlength handling. Never log the loopback mail adapter's code.
export async function checkCodeEntry(page, field, code) {
  const submit = page.getByRole('button', {name: 'Sign in with code', exact: true});
  const insert = async value => {
    await field.fill('');
    await field.focus();
    await page.keyboard.insertText(value);
  };
  for (const value of ['012345', '012 345', ' 012345 ', '012-345', '012\u202f345']) {
    await insert(value);
    assert.equal(await field.inputValue(), '012345');
    assert.ok(await submit.isEnabled());
  }
  for (const value of ['12345', '1234567', '012x345']) {
    await insert(value);
    assert.ok(await submit.isDisabled(), 'a malformed code must not be submitted');
  }
  await insert(code.slice(0, 3) + ' ' + code.slice(3));
}

const button = (page, name) => page.getByRole('button', {name, exact:true}).first();

async function openStudy(page, name) {
  await page.locator('.trial-options button').filter({hasText:name}).click();
  await button(page, 'Open study').click();
  await button(page, 'Continue drawing').click();
  await page.locator('.cad-workspace').waitFor();
}

async function download(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return { name:file.suggestedFilename(), data:await readFile(await file.path()) };
}

async function exportPlan(page, warning, capture, example) {
  await button(page, 'Client preview').click();
  const file = await download(page, /Download .*SVG/);
  const text = await page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    if (doc.querySelector('parsererror,script')) throw Error('Invalid plan SVG');
    return Array.from(doc.querySelectorAll('text'), node => node.textContent).join(' ');
  }, file.data.toString('utf8'));
  if (warning) {
    assert.match(text, warning);
    assert.match(text, /REVIEW ONLY/);
    assert.match(file.name, /review/);
    assert.ok(await page.getByRole('dialog').getByRole('alert').isVisible());
    await capture?.(page, example);
    assert.equal(await button(page, 'Download concept SVG').count(), 0);
  } else {
    assert.doesNotMatch(text, /REVIEW ONLY/);
    assert.equal(file.name, 'groundwork-concept.svg');
  }
  await page.keyboard.press('Escape');
}

export async function checkFurniture(page, touch = false) {
  await button(page, 'Furnish').click();
  const modal = page.getByRole('dialog');
  const number = n => modal.locator("svg text").filter({hasText:new RegExp("^" + n + "$")}).first();
  const select = n => touch ? number(n).tap() : number(n).click();
  const x = page.getByLabel('X · right (mm)', {exact:true});
  const item = modal.getByRole("combobox", {name:"Selected furniture",exact:true});
  await select(3);
  assert.equal(await item.evaluate(el=>el.selectedIndex),2);
  assert.equal(await x.inputValue(),'2400');
  await select(1);
  assert.equal(await x.inputValue(),'-2400');
  assert.ok(await button(page,'Apply furniture').isDisabled());
  await select(3);
  const floor = modal.locator('svg rect[fill="#eeeadd"]');
  const box = await floor.boundingBox();
  const position = {x:box.width * .70, y:box.height * .72};
  if (touch) await floor.tap({position});
  else await floor.click({position});
  assert.ok(Math.abs(Number(await x.inputValue()) - 1920) < 50);
  await select(1);
  assert.equal(await x.inputValue(),'-2400');
  await button(page,'Apply furniture').click();
  await page.locator('button[title^="Undo"]').first().click();
  await button(page,'Furnish').click();
  await select(3);
  assert.equal(await x.inputValue(),'2400');
  await page.keyboard.press('Escape');
}

export async function checkPlanWarnings(page, capture) {
  await openStudy(page, 'Design office');
  await checkFurniture(page);
  await button(page, 'Furnish').click();
  await page.getByLabel('X · right (mm)', {exact:true}).fill('12000');
  await button(page, 'Apply furniture').click();
  await exportPlan(page, /inside the original room boundary/, capture, 'outside-review');
  await page.locator('button[title^="Undo"]').click();
  await exportPlan(page, null);
  await page.locator('.cad-object-select').filter({hasText:'West perimeter wall'}).first().click();
  const length = page.getByRole('spinbutton',{name:'Length m',exact:true});
  await length.fill('4');
  await length.press('Enter');
  await exportPlan(page, /wall ends do not form the recorded rectangle/, capture, 'wall-review');
  await page.locator('button[title^="Undo"]').click();
  await exportPlan(page, null);
}

export async function checkRecoveredGuide(page, capture) {
  const click = name => button(page, name).click();
  await click('Furnish');
  await page.getByLabel('X · right (mm)', {exact:true}).fill('-1800');
  await click('Apply furniture');
  await click('Storage');
  const office = await download(page, 'Download recovery file');
  await page.keyboard.press('Escape');
  await click('Keep in tab');
  await page.getByText('Only in memory', {exact:true}).waitFor();
  page.once('dialog', d => d.accept());
  await page.goto('/trial');
  await page.getByRole('checkbox').check();
  await openStudy(page,'One-bedroom flat');
  await click('Trial guide');
  await page.getByLabel('Revise the design').selectOption('Blocked');
  await page.keyboard.press('Escape');
  await click('Versions');
  await page.getByLabel('Version name').fill('Saved flat');
  await click('Keep version');
  await page.keyboard.press('Escape');
  await click('Storage');
  await page.locator('input[type=file]').setInputFiles({name:office.name, mimeType:'application/json',buffer:office.data});
  await button(page, 'Open verified copy in this tab').waitFor();
  await capture?.(page, "restore-preview");
  const preview = await page.getByRole('dialog').innerText();
  await click('Open verified copy in this tab');
  await click('Trial guide');
  await capture?.(page, 'restored-office');
  const guide = await page.getByRole('dialog').innerText();
  assert.ok(guide.includes('Design office') && !guide.includes('move the sofa'), 'office restore must replace the flat guide');
  assert.match(preview, /Design office.*9600 × 6600 mm/);
  assert.match(preview, /clears.*feedback/);
  assert.equal(await button(page,'Download feedback').count(),0);
  await click('Start private feedback');
  assert.equal(await page.getByLabel('Revise the design').inputValue(),'Not attempted');
  await page.getByLabel(/Satisfaction/).fill('7');
  const feedback = JSON.parse((await download(page,'Download feedback')).data);
  assert.equal(feedback.brief,'office');
  assert.equal(feedback.tasks[1].result,'Not attempted');
  await page.keyboard.press('Escape');
  await click('Client preview');
  await page.getByRole('dialog').locator('summary').first().click();
  assert.match(await page.getByRole('dialog').innerText(),/Desk at X -1800/);
  await page.keyboard.press('Escape');
  await click('Versions');
  await page.getByText('Saved flat',{exact:true}).locator('..').getByRole('button',{name:'Open as draft'}).click();
  await click('Trial guide');
  assert.match(await page.getByRole('dialog').innerText(), /One-bedroom flat/);
  assert.equal(await button(page,'Download feedback').count(),0);
  await page.keyboard.press('Escape');
}
