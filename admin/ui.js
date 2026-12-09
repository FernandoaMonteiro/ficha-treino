const panels = [...document.querySelectorAll('[data-panel]')];
const status = document.querySelector('#status');

export function showPanel(name, { focus = false } = {}) {
  for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
  if (focus) panels.find(panel => panel.dataset.panel === name)?.querySelector('h2')?.focus();
}

export function showStatus(message) {
  status.textContent = message;
}

export function handleSubmit(form, work) {
  const button = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      await work(new FormData(form));
    } finally {
      form.removeAttribute('aria-busy');
      button.disabled = false;
    }
  });
}


// Os rótulos de dispositivos vêm do Auth e são inseridos apenas como texto.
export function showFactors(form, factors) {
  const select = form.elements.factor;
  select.replaceChildren(...factors.map((factor, index) => {
    const option = document.createElement('option');
    option.value = factor.id;
    option.textContent = factor.friendly_name || `Autenticador ${index + 1}`;
    return option;
  }));
  select.closest('label').hidden = factors.length < 2;
}
