import { onAppearanceChange, setPreviewAppearance } from './appearance.js';
import { openDemo } from './demo.js';
const find=selector=>document.querySelector(selector);
const days=find('#days');
const exerciseList=find('#exercises');
const tokens={background:'bg',card:'card',accent:'accent',text:'text',muted:'muted',onAccent:'on-accent',outline:'outline'};
const week=['Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado','Domingo'];
const editorPreview=document.body.hasAttribute('data-editor-preview') && parent!==window;
let mediaRequest=0;
let mediaPending;

function requestSource(entry,signal) {
  return new Promise(resolve=>{
    const request=++mediaRequest;
    mediaPending={request,resolve};
    signal.addEventListener('abort',()=>{
      if(mediaPending?.request===request) mediaPending=null;
      resolve(null);
    },{once:true});
    parent.postMessage({type:'training-media',request,item:entry.item,index:entry.index},location.origin);
  });
}

function node(tag,text,classes) {
  const result=document.createElement(tag);
  if (text!==undefined) result.textContent=text;
  if (classes) result.className=classes;
  return result;
}
function button(text, action) {
  const result=node('button',text);
  result.type='button';
  result.addEventListener('click',action);
  return result;
}

function exercise(item,label) {
  const content=node('div',undefined,'preview-item');
  const title=node('h3');
  title.append(node('span',label,'exercise-number'),node('span',item.name,'exercise-name'));
  const details=node('dl',undefined,'metrics');
  const repetitions=item.repsMin===item.repsMax?String(item.repsMin):item.repsMin+'–'+item.repsMax;
  for(const [name,value] of [['Séries',item.sets],['Repetições',repetitions],
    ['Descanso',item.restSeconds?item.restSeconds+' s':'Sem descanso']]) {
    const metric=node('div');
    metric.append(node('dt',name),node('dd',String(value)));
    details.append(metric);
  }
  const line=node('div',undefined,'exercise-bottom');
  line.append(details);
  if(item.demonstrations.length) {
    const play=button('▶',()=>openDemo({
      name:item.name,
      demonstrations:item.demonstrations.map(entry=>({...entry,type:entry.format})),
    },play,{sourceLoader:editorPreview?requestSource:null,paged:true}));
    play.className='play';
    play.setAttribute('aria-label','Ver demonstrações de '+item.name);
    line.append(play);
  }
  content.append(title,line);
  const observations=item.observations;
  const execution=Object.hasOwn(item,'executionInstructions') ? item.executionInstructions : item.instructions;
  if(observations) content.append(node('p',observations,'muted exercise-note'));
  if(execution) content.append(node('p',execution,'muted exercise-note'));
  return content;
}

function selectDay(data,index) {
  const entries=data.days.find(day=>day.weekday===index+1);
  const items=entries?.exercises || [];
  [...days.children].forEach((control,position)=>control.setAttribute('aria-pressed',String(index===position)));
  find('#weekday').textContent=week[index];
  find('#workout-title').textContent=entries?.muscleGroup || 'Sem treino';
  find('#exercise-count').textContent=items.length+' '+(items.length===1?'exercício':'exercícios');
  find('#rest').hidden=items.length>0;
  exerciseList.replaceChildren();
  for(let pos=0;pos<items.length;pos++) {
    const item=items[pos];
    const card=node('li',undefined,'exercise card');
    if(item.groupKey && items[pos+1]?.groupKey===item.groupKey) {
      card.append(node('p','Bi-set','preview-group'),exercise(item,'A'),exercise(items[++pos],'B'));
    } else card.append(exercise(item,String(pos+1).padStart(2,'0')));
    exerciseList.append(card);
  }
}

function initialize(data) {
  find('#student').textContent=data.studentName;
  find('#goal').textContent=data.goal;
  if(data.brand) {
    find('#trainer').textContent=data.brand.trainerName;
    find('.brand h1').textContent=data.brand.name;
    find('.brand p').textContent=data.brand.subtitle;
    if(data.brand.logoPath) {
      const logo=node('img');
      logo.alt='';
      logo.src=data.brand.logoPath;
      find('.brand-icon').replaceChildren(logo);
    }
  }
  if(editorPreview) setPreviewAppearance(data.appearance);
  onAppearanceChange(mode=>{
    const palette=data.brand?.[mode==='dark'?'darkPalette':'lightPalette'];
    for(const [key,property] of Object.entries(tokens)) {
      const color=palette?.[key];
      if(typeof color==='string' && /^#[a-f\d]{6}$/i.test(color)) document.documentElement.style.setProperty('--'+property,color);
      else document.documentElement.style.removeProperty('--'+property);
    }
  });
  for(const [index,name] of week.entries()) {
    const control=button(name.slice(0,3),()=>selectDay(data,index));
    control.setAttribute('aria-label',name);
    days.append(control);
  }
  selectDay(data,editorPreview?data.selectedDay-1:(new Date().getDay()+6)%7);
}

export const ready=editorPreview ? new Promise((resolve,reject)=>{
  let initialized=false;
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin || event.source!==parent) return;
    if(!initialized && event.data?.type==='training-preview') {
      initialized=true;
      try {initialize(event.data.sheet);resolve();}
      catch(error){reject(error);}
    }
    if(event.data?.type==='training-media-result' && mediaPending?.request===event.data.request) {
      mediaPending.resolve(event.data.url);
      mediaPending=null;
    }
  });
  parent.postMessage({type:'training-preview-ready'},location.origin);
}) : fetch('./dados',{cache:'no-store'}).then(response=>{
  if(!response.ok) throw new Error('Acesso indisponível');
  return response.json();
}).then(initialize);

if (!document.querySelector('script[data-sheet-module]')) {
  void ready.catch(()=>{
    find('#student').textContent='Não foi possível carregar sua ficha.';
    const retry=node('a','Tentar novamente');
    retry.href=location.href;
    find('#goal').replaceChildren(retry);
  });
}
