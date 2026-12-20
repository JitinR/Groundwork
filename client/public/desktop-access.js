// A classic script shared by both Vite entries and the standalone workspace guide.
// Run before any app imports. A resized desktop window must never unmount a drawing.
(() => {
  const { userAgent, userAgentData, platform, maxTouchPoints } = navigator;
  const mobileOS = /Android|iPhone|iPod|iPad|Windows Phone|IEMobile|Opera Mini|webOS|BlackBerry|BB10|Silk\/|Mobile\b/i;
  const ipadDesktopMode = platform === 'MacIntel' && maxTouchPoints > 1;
  // Some Android browsers report desktop Linux when "Desktop site" is selected.
  const compactTouchLinux = /^Linux/.test(platform) && !/CrOS/.test(userAgent)
    && maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches
    && !matchMedia('(any-pointer: fine)').matches && Math.min(screen.width, screen.height) < 600;
  const mobile = userAgentData?.mobile || mobileOS.test(userAgentData?.platform || '')
    || mobileOS.test(userAgent) || ipadDesktopMode || compactTouchLinux;
  const root = document.documentElement;
  root.dataset.groundworkDevice = mobile ? 'mobile' : 'desktop';
  if (!mobile) return;

  root.hidden = true;
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/desktop-access.css';
  document.head.append(style);

  document.addEventListener('DOMContentLoaded', () => {
    document.title = 'Open on a computer — Groundwork';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#f4f2e9');
    // Copy only allowlisted destinations. Never copy auth callbacks, private project
    // identifiers, share tokens, query parameters or arbitrary fragments.
    const path = location.pathname.replace(/\/$/, '');
    const target = new URL(['/design', '/trial', '/trial/monitor', '/login', '/signup', '/dashboard'].includes(path) ? path : '/', location.origin);
    const invitation = path === '/trial' && /^#group=[a-f0-9]{32}$/.test(location.hash);
    if (invitation) target.hash = location.hash;
    if (path === '/design' && new URLSearchParams(location.search).get('device') === 'shared') {
      target.search = '?device=shared';
    }
    const page = document.createElement('main');
    page.id = 'computer-required';
    page.innerHTML = `
      <div class="gw-wordmark"><svg viewBox="0 0 48 48" width="28" height="28" fill="none" aria-hidden="true">
        <path d="M39 9H9v30h30V24H24" stroke="currentColor" stroke-width="5"/><path d="M39 9v8" stroke="#a44822" stroke-width="5"/></svg>groundwork<sup>®</sup></div>
      <section>
        <svg class="gw-desk" viewBox="0 0 330 174" fill="none" stroke="currentColor" aria-hidden="true">
          <g stroke="#b6b7a8" stroke-dasharray="3 4"><path d="M12 24h306M12 132h306M66 6v152M264 6v152"/></g>
          <path d="M19 155h292M128 155h74M148 155l4-23h26l4 23" stroke-width="1.8"/>
          <rect x="66" y="24" width="198" height="108" rx="5" fill="#faf9f3" stroke-width="2"/>
          <path d="M66 118h198M115 43h96v57h-96zM162 43v32m0 12v13m0-33h49m-22 0v33" stroke-width="2"/>
          <path d="M162 75h-12a12 12 0 0 0 12 12M130 100V86a14 14 0 0 1 14 14" stroke="#a44822"/>
          <path d="M130 100h14" stroke="#faf9f3" stroke-width="3"/>
          <path d="M102 43v57m-3-54 6-6m-6 63 6-6m112-54h14m-7-7v14" stroke="#a44822"/>
          <circle cx="165" cy="125" r="1.6" fill="#a44822" stroke="none"/>
        </svg>
        <h1>Open Groundwork on a computer.</h1>
        <p>The design studio needs a desktop or laptop for 3D modelling and precise drawing. Phones and tablets aren’t supported.</p>
        <p class="gw-instructions"></p>
        <button type="button">Copy desktop link</button>
        <input aria-label="Desktop link" readonly hidden />
        <div role="status" aria-live="polite"></div>
      </section>
      <footer><a href="/privacy.html">Privacy</a><a href="/use-and-limitations.html">Use &amp; limits</a></footer>`;
    const copy = page.querySelector('button');
    const field = page.querySelector('input');
    const status = page.querySelector('[role=status]');
    page.querySelector('.gw-instructions').textContent = invitation
      ? 'Copy your private group link to your computer. Open it there and sign in to Groundwork.'
      : 'Open the link in your computer’s browser and sign in to Groundwork.';
    if (invitation) copy.textContent = 'Copy private trial link';
    if (/^\/(share|editor|auth|billing)\//.test(path)) {
      page.querySelector('.gw-instructions').textContent = 'Open the original link on your computer. The button below copies only the Groundwork home page.';
      copy.textContent = 'Copy home page link';
    }
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(target.href);
        field.hidden = true;
        status.textContent = invitation ? 'Private link copied. Keep it to yourself.' : 'Link copied.';
      } catch {
        field.value = target.href;
        field.hidden = false;
        field.focus();
        field.select();
        status.textContent = 'Select and copy the link above.';
      }
    });
    document.body.replaceChildren(page);
    root.hidden = false;
  }, { once: true });
})();
