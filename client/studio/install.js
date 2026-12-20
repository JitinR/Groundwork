import './styles/install.css';

const standalone = window.matchMedia('(display-mode: standalone)');
let pending = null;
let installed = standalone.matches || navigator.standalone === true;
let prompting = false;
const root = document.documentElement;
function reflectInstallState() {
  root.toggleAttribute('data-install-available', !installed);
}
reflectInstallState();
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  pending = event;
});
window.addEventListener('appinstalled', () => {
  installed = true;
  pending = null;
  reflectInstallState();
  document.getElementById('gw-install-help')?.close();
});

// Attach the prompt listener before the browser discovers the manifest.
const manifest = document.createElement('link');
manifest.rel = 'manifest';
manifest.href = '/manifest.webmanifest';
document.head.append(manifest);

function instructions() {
  const help = document.createElement('dialog');
  help.id = 'gw-install-help';
  help.setAttribute('aria-labelledby', 'gw-install-title');
  help.innerHTML = `
    <img src="/logo.svg" width="44" height="44" alt="">
    <h2 id="gw-install-title">Install Groundwork</h2>
    <p>Run the studio in its own window on this computer.</p>
    <p><strong>Chrome or Edge</strong> Look for the install icon in the address bar, or choose the install option in the browser menu.</p>
    <p><strong>Safari on Mac</strong> Choose File → Add to Dock if available.</p>
    <p>If your browser doesn’t offer installation, keep using this tab. Groundwork sign-in and an internet connection are still required to get started. Use your original invitation for group trials.</p>
    <form method="dialog"><button autofocus>Continue in browser</button></form>`;
  document.body.append(help);
  help.addEventListener('close', () => help.remove(), { once: true });
  help.showModal();
}

// Buttons appear on both the static landing page and routed React screens.
document.addEventListener('click', async event => {
  if (installed || prompting || !event.target.closest?.('[data-install-groundwork]')) return;
  if (!pending) return instructions();
  const request = pending;
  pending = null;
  prompting = true;
  try {
    await request.prompt();
    const choice = await request.userChoice;
    if (choice.outcome === 'accepted') {
      installed = true;
      reflectInstallState();
    }
  } catch {
    instructions();
  } finally {
    prompting = false;
  }
});
