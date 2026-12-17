import { notify } from '../js/notifications.js';

const panels = [...document.querySelectorAll('[data-panel]')];
const status = document.querySelector('#status');

export function showPanel(name, { focus = false } = {}) {
  for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
  if (focus) panels.find(panel => panel.dataset.panel === name)?.querySelector('h2')?.focus();
}

export function showStatus(message, type) {
  if (status) status.textContent = type ? '' : message;
  if (type) notify(message,type);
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

export function selectStudents(control, students, selected = '') {
  control.replaceChildren(new Option('Selecionar aluno',''),
    ...students.map(student=>new Option(student.first_name,student.id)));
  control.value=selected;
}

export function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
export function field(parent, text, control) {
  const label = element('label', text+' ');
  label.append(control);
  parent.append(label);
  return control;
}
export function button(parent, text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click',action);
  parent.append(node);
  return node;
}
export function input(type, value = '') {
  const node = element('input');
  node.type = type;
  node.value = value;
  return node;
}
