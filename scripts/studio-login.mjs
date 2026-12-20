import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export async function requireStudioLogin(page) {
  await page.waitForURL(url => url.pathname === '/login');
  await page.getByLabel("Email or username", { exact: true }).waitFor();
  assert.equal(await page.locator('.local-studio, .trial-page').count(), 0);
  assert.equal(await page.getByText("Design without an account", { exact: true }).count(), 0);
}

// Use real local signup, email verification and session cookies. Never run on a hosted URL.
export async function signInToStudio(page, baseURL, target, { email, password, otp = false, enterOtp, checkResume = false } = {}) {
  assert.match(baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(new URL(page.url()).origin, baseURL);
  await requireStudioLogin(page);
  if (!email) {
    const setup = await page.context().browser().newContext({ baseURL });
    try {
      const username = 'Studio_' + randomBytes(4).toString('hex');
      email = username + '@example.test';
      password = 'Studio9!' + randomBytes(18).toString('hex');
      const signup = await setup.request.post('/api/auth/signup', {
        data: { username, email, password, confirmPassword: password }
      });
      assert.equal(signup.status(), 201);
      const code = (await signup.json()).devOtp;
      assert.match(code, /^\d{6}$/);
      const verified = await setup.request.post('/api/auth/verify-email', { data: { email, code } });
      assert.equal(verified.status(), 200);
    } finally { await setup.close(); }
  }
  const click = name => page.getByRole('button', { name, exact: true }).click();
  if (otp) await click('Email code');
  await page.getByLabel('Email or username', { exact: true }).fill(email);
  if (otp) {
    // Chromium can discard the POST body before response.json() reads it.
    // Forward the single loopback request unchanged and capture the test mail
    // adapter's code while the response is still owned by Playwright.
    let code;
    await page.route(baseURL + '/api/auth/otp/request', async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() === 200) code = (await response.json()).devOtp;
      await route.fulfill({ response });
    }, { times: 1 });
    await click('Send me a code');
    const field = page.getByLabel('6-digit code', { exact: true });
    await field.waitFor();
    assert.ok(/^\d{6}$/.test(code));
    if (checkResume) {
      const countdown = page.getByRole("button",{name:/^Resend in /});
      assert.ok(await countdown.isDisabled());
      await field.fill("000000");
      await page.reload();
      await field.waitFor();
      assert.equal(await field.inputValue(),"");
      const id = page.getByLabel("Email or username",{exact:true});
      assert.equal(await id.inputValue(),"");
      await id.fill(email);
      assert.ok(await countdown.isDisabled());
    }
    if (enterOtp) await enterOtp(page, field, code);
    else await field.fill(code);
    await click('Sign in with code');
  } else {
    await page.locator('input[autocomplete="current-password"]').fill(password);
    await click('Sign in');
  }
  await page.waitForURL(url => url.href === baseURL + target);
  const me = await page.request.get('/api/auth/me');
  assert.equal(me.status(), 200);
  assert.equal((await me.json()).user.email.toLowerCase(), email.toLowerCase());
}
