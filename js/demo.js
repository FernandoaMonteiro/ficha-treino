import { openModal } from './modal.js';
import { notify, showAccountNotice } from './notifications.js';

showAccountNotice();

const dialog = document.querySelector('#demo');
const title = document.querySelector('#demo-title');
const closeButton = document.querySelector('#close-demo');
const mediaFrame = document.querySelector('#demo-media');
const status = document.querySelector('#demo-status');
const retry = document.querySelector('#retry-demo');
let activeExercise;
let resolveSource;
let stopMedia;
let pointerStartedOutside = false;
let demonstrationIndex = 0;
let navigation;

function showPlaceholder(message) {
  mediaFrame.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/></svg>';
  status.textContent = message;
}

function loadDemo() {
  stopMedia?.();
  stopMedia=null;
  const demonstrations=activeExercise.demonstrations || [];
  const media = demonstrations[demonstrationIndex] || activeExercise.demo;
  retry.hidden = true;
  if (!media) {
    showPlaceholder('Demonstração ainda indisponível nesta ficha.');
    return;
  }
  const isVideo = media.type === 'mp4';
  const element = document.createElement(isVideo ? 'video' : 'img');
  status.textContent = 'Carregando demonstração…';
  mediaFrame.replaceChildren(element);

  const request=new AbortController();
  let localVideo;
  const timeout = setTimeout(() => finish(false), 15000);
  stopMedia=()=>{
    clearTimeout(timeout);
    request.abort();
    if (isVideo && element.hasAttribute('src')) {
      element.pause();
      element.removeAttribute('src');
      element.load();
    } else element.removeAttribute('src');
    if(localVideo) URL.revokeObjectURL(localVideo);
  };
  function finish(success) {
    clearTimeout(timeout);
    if (request.signal.aborted || !dialog.open || !mediaFrame.contains(element)) return;
    if (success) {
      status.textContent = [demonstrations.length>1 ? (demonstrationIndex+1)+' / '+demonstrations.length : '',
        media.title,media.description].filter(Boolean).join(' · ');
      return;
    }
    stopMedia();
    showPlaceholder('');
    notify('Não foi possível carregar a demonstração.','error');
    retry.hidden = false;
  }

  element.addEventListener(isVideo ? 'loadeddata' : 'load', () => finish(true), { once: true });
  element.addEventListener('error', () => finish(false), { once: true });
  if (isVideo) {
    element.defaultMuted = true;
    element.muted = true;
    element.playsInline = true;
    element.autoplay = true;
    element.loop = true;
    element.setAttribute('aria-label', `Demonstração de ${activeExercise.name}`);
  } else {
    element.alt = media.alt ?? `Demonstração de ${activeExercise.name}`;
  }
  function show(source) {
    if (request.signal.aborted || !dialog.open) return;
    if (!source) {finish(false);return;}
    element.src=source;
    if (isVideo) element.play().catch(()=>{
      if (!request.signal.aborted && dialog.open) element.controls=true;
    });
  }
  if (resolveSource) {
    Promise.resolve(resolveSource(media,request.signal)).then(show,()=>finish(false));
  } else if(isVideo && media.src) {
    const url=new URL(media.src,location.href);
    if(url.origin!==location.origin || !/^\/aluno\/[a-f0-9-]{36}\/ficha\/(?:proposta\/)?midia\//.test(url.pathname)) {
      show(media.src);
      return;
    }
    // O arquivo privado vem pelo mesmo caminho autorizado, online ou sincronizado.
    fetch(url,{signal:request.signal,redirect:'error'}).then(async response=>{
      const type=response.headers.get('content-type')?.split(';')[0];
      if(!response.ok || type!=='video/mp4') throw new Error('Vídeo indisponível');
      const blob=await response.blob();
      if(request.signal.aborted) return;
      if(!blob.size || blob.size>10*1024*1024) throw new Error('Vídeo indisponível');
      localVideo=URL.createObjectURL(blob);
      show(localVideo);
    }).catch(()=>finish(false));
  } else show(media.src);
}

export function openDemo(exercise, trigger, {sourceLoader, paged=false}={}) {
  navigation?.remove();
  navigation=null;
  activeExercise = exercise;
  resolveSource = sourceLoader;
  demonstrationIndex=0;
  title.textContent = exercise.name;
  openModal(dialog,trigger);
  if(exercise.demonstrations?.length>1) {
    navigation=document.createElement('div');
    navigation.setAttribute('role','group');
    navigation.setAttribute('aria-label','Escolher demonstração');
    if(paged) {
      navigation.className='preview-controls';
      const controls=[['Anterior',-1],['Próxima',1]].map(([label,step])=>{
        const button=document.createElement('button');
        button.type='button';
        button.className='retry';
        button.textContent=label;
        button.addEventListener('click',()=>{
          demonstrationIndex+=step;
          setAvailability();
          status.tabIndex=-1;
          status.focus({preventScroll:true});
          loadDemo();
        });
        return button;
      });
      const setAvailability=()=>{
        controls[0].disabled=demonstrationIndex===0;
        controls[1].disabled=demonstrationIndex===exercise.demonstrations.length-1;
      };
      setAvailability();
      navigation.append(...controls);
    } else for(const [index,demo] of exercise.demonstrations.entries()) {
      const control=document.createElement('button');
      control.type='button';
      control.className='retry';
      control.textContent=demo.title || 'Demonstração '+(index+1);
      control.setAttribute('aria-pressed',String(index===0));
      control.addEventListener('click',()=>{
        demonstrationIndex=index;
        for(const [position,button] of [...navigation.children].entries()) {
          button.setAttribute('aria-pressed',String(index===position));
        }
        loadDemo();
      });
      navigation.append(control);
    }
    mediaFrame.after(navigation);
  }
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
  if (dialog.open) return;
  stopMedia?.();
  stopMedia=null;
  activeExercise=null;
  resolveSource=null;
  mediaFrame.replaceChildren();
  navigation?.remove();
  navigation=null;
  status.textContent = '';
  retry.hidden=true;
});
