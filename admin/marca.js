import { supabaseConfig } from './config.js';
import { createAuthClient, getAdminAccess, readResult, watchAdminActivity } from './access.js';
import { button, element, field, handleSubmit, input, showStatus } from './ui.js';
import { createExerciseMedia } from './exercise-media.js';
import { applyBrandTheme, currentMode, defaultPalette } from './theme.js';

const find = selector => document.querySelector(selector);
const brand = find('#brand');
const workspace = find('#brand-workspace');
const weekdays = ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'];
const blank = value => String(value ?? '').trim() || null;
const paletteFields = {
  background:'Fundo', card:'Cartão', accent:'Destaque', text:'Texto',
  muted:'Texto secundário', onAccent:'Texto sobre destaque', outline:'Contorno',
};
const defaults = {light_palette:defaultPalette('light'),dark_palette:defaultPalette('dark')};

function contrast(first,second) {
  function luminance(hex) {
    const channels=hex.slice(1).match(/../g).map(channel=>{
      const value=parseInt(channel,16)/255;
      return value<=0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4;
    });
    return channels[0]*0.2126+channels[1]*0.7152+channels[2]*0.0722;
  }
  const pair=[luminance(first),luminance(second)].sort((a,b)=>a-b);
  return (pair[1]+0.05)/(pair[0]+0.05);
}

async function start() {
  const client=createAuthClient(supabaseConfig);
  const read=async query=>readResult(await query);
  let owner, settings;
  let brandDirty=false;
  function lock() {
    workspace.hidden=true;
    showStatus('Sua sessão terminou. Entre novamente na área administrativa.');
  }
  async function auth() {
    if ((await getAdminAccess(client)).state==='authorized') return;
    lock();
    throw new Error('Acesso administrativo indisponível.');
  }
  const {upload,readMedia}=createExerciseMedia(client,()=>owner);
  let savedLogo;
  let previewLogo;
  let previewDay=1;
  const theme=find('#brand-theme');
  theme.value=currentMode()+'_palette';
  const paletteFrom=(values,mode)=>Object.fromEntries(Object.keys(paletteFields)
    .map(key=>[key,values.get(mode+'_'+key)]));
  const contrastValid=palette=>['background','card'].every(surface=>['text','muted','accent'].every(ink=>
    contrast(palette[surface],palette[ink])>=4.5) && contrast(palette[surface],palette.outline)>=3)
    && contrast(palette.accent,palette.onAccent)>=4.5;

  function applyPalette(node,palette) {
    for(const [key,value] of Object.entries({...defaults[theme.value],...palette})) {
      if(/^#[a-f0-9]{6}$/i.test(value)) node.style.setProperty('--sheet-'+key,value);
    }
  }


  function renderSheet(root, data, palette, days, dayIndex, switchDay, logo) {
    root.className='sheet-preview';
    applyPalette(root,palette);
    const heading=element('header');
    if(logo) {
      const image=element('img');
      image.src=logo;
      image.alt='';
      heading.append(image);
    }
    heading.append(element('h3',data.brand_name || 'TRAINING'),element('p',data.subtitle || 'Personal Trainer'));
    const profile=element('div');
    profile.className='sheet-card';
    profile.append(element('p','Treinador '+(data.trainer_display_name || '')),element('h3',
      'Aluno'),element('p','Objetivo do treino'));
    const week=element('nav');
    week.className='sheet-week';
    week.setAttribute('aria-label','Semana de treino');
    ['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'].forEach((label,index)=>{
      const control=button(week,label,()=>switchDay(index+1));
      control.setAttribute('aria-label',weekdays[index]);
      control.setAttribute('aria-pressed',String(dayIndex===index+1));
    });
    const day=days[dayIndex-1];
    const title=element('h3',weekdays[dayIndex-1]+' · '+(day?.muscleGroup || 'Descanso'));
    const list=element('ol');
    list.className='sheet-list';
    let group;
    let card;
    for(const [index,item] of (day?.items || []).entries()){
      if(!item.groupKey || group!==item.groupKey) {
        card=element('li');
        card.className='sheet-card';
        card.append(element('strong',item.groupKey?'Bi-set':String(index+1).padStart(2,'0')));
        list.append(card);
      }
      const letter=item.groupKey?(group===item.groupKey?'B · ':'A · '):'';
      card.append(element('h4',letter+(item.name || 'Exercício')),
        element('p',item.sets+' séries · '+(item.repsMin===item.repsMax?item.repsMin:item.repsMin+'–'+item.repsMax)+
          ' repetições · '+(item.restSeconds?item.restSeconds+' s':'Sem descanso')));
      if(item.instructions) card.append(element('p',item.instructions));
      group=item.groupKey;
    }
    root.replaceChildren(heading,profile,week,title,day?.items?.length?list:element('p','Dia sem exercícios programados na ficha.'));
  }

  function renderBrand() {
    const values=new FormData(brand);
    const palette=paletteFrom(values,theme.value);
    const invalid=Object.keys(defaults).filter(mode=>!contrastValid(paletteFrom(values,mode)))
      .map(mode=>mode==='light_palette'?'claro':'escuro');
    find('#contrast-status').textContent=invalid.length?'Ajuste o contraste no modo '+invalid.join(' e ')+'.':'Contraste adequado nos dois temas.';
    const data={brand_name:values.get('name'),subtitle:values.get('subtitle'),trainer_display_name:values.get('trainer')};
    const logo=values.has('removeLogo')?null:previewLogo || savedLogo;
    const sample=weekdays.map((_,index)=>index%2?{items:[]}:{muscleGroup:'Membros inferiores',
      items:[{name:'Agachamento',sets:3,repsMin:10,repsMax:12,restSeconds:60}]});
    renderSheet(find('#brand-preview'),data,palette,sample,previewDay,day=>{previewDay=day;renderBrand();},logo);
  }
  brand.addEventListener('input',event=>{
    brandDirty=true;
    if(event.target===brand.elements.logo){
      if(previewLogo) URL.revokeObjectURL(previewLogo);
      previewLogo=event.target.files[0]?.type==='image/png'?URL.createObjectURL(event.target.files[0]):null;
      if(previewLogo) brand.elements.removeLogo.checked=false;
    }
    renderBrand();
  });
  theme.addEventListener('change',renderBrand);
  find('#reset-palette').addEventListener('click',()=>{
    for(const [mode,palette] of Object.entries(defaults)) {
      for(const [key,color] of Object.entries(palette)) brand.elements[mode+'_'+key].value=color;
    }
    brandDirty=true;
    renderBrand();
    showStatus('Cores padrão restauradas! Salve a marca para aplicar.','success');
  });
  async function loadBrand() {
    settings=await read(client.from('brand_settings').select('*').eq('trainer_id',owner).maybeSingle());
    applyBrandTheme(settings);
    brand.reset();
    brandDirty=false;
    if(previewLogo) URL.revokeObjectURL(previewLogo);
    if(savedLogo) URL.revokeObjectURL(savedLogo);
    previewLogo=null;
    savedLogo=null;
    if(settings?.logo_path) {
      try {savedLogo=URL.createObjectURL(await readMedia(settings.logo_path));} catch {}
    }
    brand.elements.name.value=settings?.brand_name || 'TRAINING';
    brand.elements.subtitle.value=settings?.subtitle || 'Personal Trainer';
    brand.elements.trainer.value=settings?.trainer_display_name || '';
    find('#palettes').replaceChildren();
    for (const [mode,label] of [['light_palette','Modo claro'],['dark_palette','Modo escuro']]) {
      const row=element('fieldset');
      row.append(element('legend',label));
      for (const [key,caption] of Object.entries(paletteFields)) {
        const control=field(row,caption,input('color',settings?.[mode]?.[key] || defaults[mode][key]));
        control.name=mode+'_'+key;
      }
      find('#palettes').append(row);
    }
    renderBrand();
  }
  handleSubmit(brand, async values=>{
    try {
      await auth();
      const data={brand_name:blank(values.get('name')),subtitle:blank(values.get('subtitle')),
        trainer_display_name:blank(values.get('trainer'))};
      for (const mode of Object.keys(defaults)) {
        const palette=paletteFrom(values,mode);
        if (!contrastValid(palette)) {
          showStatus('Ajuste o contraste das cores antes de salvar a marca.');
          return;
        }
        data[mode]=palette;
      }
      const file=values.get('logo');
      data.logo_path=file?.size ? await upload(file,'png') : values.has('removeLogo') ? null : settings?.logo_path || null;
      await read(settings ? client.from('brand_settings').update(data).eq('trainer_id',owner) :
        client.from('brand_settings').insert({...data,trainer_id:owner}));
      await loadBrand();
      showStatus('Marca salva com sucesso!','success');
    } catch {
      if (!workspace.hidden) showStatus('Não foi possível salvar a marca. Confira os dados e tente novamente.','error');
    }
  });

  await auth();
  owner=(await read(client.from('trainers').select('id').single())).id;
  await loadBrand();
  workspace.hidden=false;
  showStatus('');
  window.addEventListener('beforeunload',event=>{if(brandDirty) event.preventDefault();});
  window.addEventListener('pagehide',()=>{
    if(previewLogo) URL.revokeObjectURL(previewLogo);
    if(savedLogo) URL.revokeObjectURL(savedLogo);
  });
  watchAdminActivity(lock);
  client.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT') lock();});
}
start().catch(()=>showStatus('Painel de marca indisponível. Verifique sua sessão.'));
