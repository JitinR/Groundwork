// Keep leading zeros. Do not shorten an invalid code into a valid one.
export function normalizeCode(raw: string) {
  return raw.replace(/[\s\u2010-\u2015-]/gu, "");
}

export function completeCode(value: string) {
  return /^[0-9]{6}$/.test(value);
}
