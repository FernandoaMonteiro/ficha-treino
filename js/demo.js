const dialog = document.querySelector('#demo');
const title = document.querySelector('#demo-title');
const closeButton = document.querySelector('#close-demo');
const mediaFrame = document.querySelector('#demo-media');
const status = document.querySelector('#demo-status');
const retry = document.querySelector('#retry-demo');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let activeExercise;
let returnFocus;
let pointerStartedOutside = false;

function showPlaceholder(message) {
  mediaFrame.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>';
  status.textContent = message;
}

function loadDemo() {
  const media = activeExercise.demo;
  retry.hidden = true;
  if (!media) {
    showPlaceholder('Demonstração ainda indisponível nesta ficha.');
    return;
  }
  if (media.type === 'gif' && reducedMotion.matches) {
    showPlaceholder('Animação pausada pela preferência de movimento reduzido.');
    return;
  }

  const isVideo = media.type === 'mp4';
  const element = document.createElement(isVideo ? 'video' : 'img');
  status.textContent = 'Carregando demonstração…';
  mediaFrame.replaceChildren(element);

  const timeout = setTimeout(() => finish(false), 15000);
  function finish(success) {
    clearTimeout(timeout);
    if (!dialog.open || !mediaFrame.contains(element)) return;
    if (success) {
      status.textContent = '';
      if (isVideo && !reducedMotion.matches) element.play().catch(() => {});
      return;
    }
    showPlaceholder('Não foi possível carregar a demonstração.');
    retry.hidden = false;
  }

  element.addEventListener(isVideo ? 'loadeddata' : 'load', () => finish(true), { once: true });
  element.addEventListener('error', () => finish(false), { once: true });
  if (isVideo) {
    element.muted = true;
    element.playsInline = true;
    element.loop = !reducedMotion.matches;
    element.controls = true;
    element.setAttribute('aria-label', `Demonstração de ${activeExercise.name}`);
  } else {
    element.alt = media.alt ?? `Demonstração de ${activeExercise.name}`;
  }
  element.src = media.src;
}

export function openDemo(exercise, trigger) {
  activeExercise = exercise;
  returnFocus = trigger;
  title.textContent = exercise.name;
  dialog.showModal();
  loadDemo();
}

function outsideDialog(event) {
  const { left, right, top, bottom } = dialog.getBoundingClientRect();
  return event.target === dialog &&
    (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
}

dialog.addEventListener('pointerdown', (event) => {
  pointerStartedOutside = outsideDialog(event);
});
dialog.addEventListener('click', (event) => {
  if (pointerStartedOutside && outsideDialog(event)) dialog.close();
  pointerStartedOutside = false;
});
closeButton.addEventListener('click', () => dialog.close());
retry.addEventListener('click', () => {
  closeButton.focus();
  loadDemo();
});
dialog.addEventListener('close', () => {
  mediaFrame.replaceChildren();
  status.textContent = '';
  returnFocus?.focus({ preventScroll: true });
});
reducedMotion.addEventListener('change', () => {
  if (dialog.open && activeExercise.demo) loadDemo();
});
