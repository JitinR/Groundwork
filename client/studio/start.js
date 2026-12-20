// Both HTML entry points use the same device decision. Keep all app imports
// dynamic so mobile browsers never preload React, the session or a 3D engine.
const device = document.documentElement.dataset.groundworkDevice;
if (device === 'desktop') {
  void import('./install.js').catch(() => {
    // Installation is optional. The browser studio works without it.
    document.documentElement.removeAttribute('data-install-available');
  });
  const workspace = document.getElementById('root');
  const boot = workspace ? import('../src/main.tsx') : import('./main.js');
  boot.catch(() => {
    if (workspace) workspace.textContent = 'Groundwork could not load. Check your connection and reload this page.';
  });
} else if (!device) {
  const notice = document.createElement('p');
  notice.textContent = 'Groundwork could not start. Check your connection and reload this page.';
  document.body.replaceChildren(notice);
}
