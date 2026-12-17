const root = document.documentElement;
const system = matchMedia('(prefers-color-scheme: dark)');
const key = 'training.appearance';
const preview = document.body.hasAttribute('data-editor-preview');
const listeners = new Set();
const icons = {
  light:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/>',
  dark:'<path d="M20.8 15.1A9 9 0 0 1 8.9 3.2a9 9 0 1 0 11.9 11.9Z"/>',
};
const savedMode = value => value === 'light' || value === 'dark' ? value : null;
let choice;
if (!preview) {
  try { choice = savedMode(localStorage.getItem(key)); } catch {}
}

const header = document.querySelector('main > header');
let toggle = document.querySelector('#appearance');
if (toggle && toggle.tagName !== 'BUTTON') {
  const oldControl = toggle.closest('label.appearance') || toggle;
  toggle = document.createElement('button');
  toggle.id = 'appearance';
  oldControl.replaceWith(toggle);
}
if (!toggle && header) {
  toggle = document.createElement('button');
  toggle.id = 'appearance';
  header.append(toggle);
}
if (toggle) {
  toggle.type = 'button';
  toggle.classList.add('theme-toggle');
}

export function currentMode() {
  return choice || (system.matches ? 'dark' : 'light');
}

function apply() {
  const mode = currentMode();
  const next = mode === 'dark' ? 'light' : 'dark';
  root.dataset.theme = mode;
  if (toggle) {
    const label = next === 'light' ? 'Ativar tema claro' : 'Ativar tema escuro';
    toggle.setAttribute('aria-label',label);
    toggle.title = label;
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[next]+'</svg>';
    toggle.hidden = false;
  }
  for (const listener of listeners) listener(mode);
}

export function onAppearanceChange(listener) {
  listeners.add(listener);
  listener(currentMode());
}

export function setPreviewAppearance(mode) {
  if (!preview) return;
  choice = savedMode(mode);
  apply();
}

toggle?.addEventListener('click',()=>{
  choice = currentMode() === 'dark' ? 'light' : 'dark';
  if (!preview) {
    try { localStorage.setItem(key,choice); } catch {}
  }
  apply();
});
system.addEventListener('change',apply);
if (!preview) window.addEventListener('storage',event=>{
  if (event.key === key || event.key === null) {
    choice = savedMode(event.newValue);
    apply();
  }
});
apply();
