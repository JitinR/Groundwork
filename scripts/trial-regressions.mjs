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

async function exportPlan(page, warning) {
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
    assert.equal(await button(page, 'Download concept SVG').count(), 0);
  } else {
    assert.doesNotMatch(text, /REVIEW ONLY/);
    assert.equal(file.name, 'groundwork-concept.svg');
  }
  await page.keyboard.press('Escape');
}

export async function checkPlanWarnings(page) {
  await openStudy(page, 'Design office');
  await button(page, 'Furnish').click();
  await page.getByLabel('X · right (mm)', {exact:true}).fill('12000');
  await button(page, 'Apply furniture').click();
  await exportPlan(page, /inside the original room boundary/);
  await page.locator('button[title^="Undo"]').click();
  await exportPlan(page, null);
  await page.locator('.cad-object-select').filter({hasText:'West perimeter wall'}).first().click();
  const length = page.getByRole('spinbutton',{name:'Length m',exact:true});
  await length.fill('4');
  await length.press('Enter');
  await exportPlan(page, /wall ends do not form the recorded rectangle/);
  await page.locator('button[title^="Undo"]').click();
  await exportPlan(page, null);
}
