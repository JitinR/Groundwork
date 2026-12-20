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
