import { supabaseConfig } from './config.js';
import { createAuthClient, getAdminAccess, readResult, watchAdminActivity } from './access.js';
import { button, element, field, handleSubmit, input, selectStudents, showStatus } from './ui.js';
import { connectHelp, matchesExercise, normalize } from './ajuda.js';
import { createExerciseMedia } from './exercise-media.js';
import { applyBrandTheme, currentMode } from './theme.js';
import { createInviteDialog, studentRequest } from './student-requests.js';
import { confirmAction, openModal } from '../js/modal.js';

const find = selector => document.querySelector(selector);
const workspace = find('#workspace');
const student = find('#student');
const workout = find('#workout');
const builder = find('#builder');
const weekdays = ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'];
function choices(select, options, value = '') {
  select.replaceChildren(...options.map(([id,name]) => new Option(name,id)));
  select.value = value;
}
const blank = value => String(value ?? '').trim() || null;

async function start() {
  const client = createAuthClient(supabaseConfig);
  const callStudent=(path,payload)=>studentRequest(client,path,payload);
  const openInvite=supabaseConfig.studentAccounts ? createInviteDialog(callStudent) : null;
  let owner, people, exercises, versions, settings;
  const staged=new Map();
  let selectedDraft;
  let selectedDay=1;
  let pickTarget;
  let editingCard=false;
  let pickedItem;
  let mediaTarget;
  const picker=find('#picker');
  const mediaDialog=find('#media-dialog');
  const visibleDay=()=>find('#days').children[selectedDay-1];
  document.querySelectorAll('[data-close]').forEach(control=>
    control.addEventListener('click',()=>control.closest('dialog').close()));
  let busy = false;
  let dirty = false;
  const read = async query => readResult(await query);
  const rpc = (name,args) => read(client.rpc(name,args));
  const auth = async () => {
    if ((await getAdminAccess(client)).state !== 'authorized') {
      workspace.hidden = true;
      throw new Error('Sessão administrativa indisponível. Entre novamente.');
    }
  };
  async function run(action) {
    if (busy) return;
    busy = true;
    workspace.inert = true;
    try { await auth(); showStatus(''); await action(); }
    catch (error) {
      const detail = error.code === '40001' ? 'A ficha mudou. Reabra o rascunho e tente novamente.' : null;
      showStatus(detail || (workspace.hidden ? 'Entre novamente na área administrativa.' : 'Não foi possível concluir a operação. Tente novamente.'),'error');
    } finally {
      workspace.inert = false;
      busy = false;
    }
  }

  const {upload,readMedia,addMedia}=createExerciseMedia(client,()=>owner);
  async function loadLibrary() {
    const entries=[];
    const size=500;
    for(let start=0;;start+=size) {
      const page=await read(client.from('exercises').select('id,name,instructions,archived_at,is_reusable,synonyms')
        .order('name').order('id').range(start,start+size-1));
      entries.push(...page);
      if(page.length<size) break;
    }
    exercises=entries;
  }
  async function exerciseDemos(id) {
    if (!id) return [];
    if(staged.has(id)) return staged.get(id).media;
    const demos=await read(client.from('exercise_demonstrations').select('object_path,format,title,description')
      .eq('exercise_id',id).order('position'));
    return demos.map(({object_path,format,title,description})=>({path:object_path,format,title,description}));
  }
  const query=find('#catalog-query');
  const newExercise=find('#pick-new');
  const pickerStatus=find('#picker-status');
  const newMedia=find('#new-exercise-media');
  const addNewMedia=find('#pick-media');
  let libraryLoad;
  let libraryReady=true;
  function openPicker(target, edit = false) {
    if(picker.open) return;
    pickTarget=target;
    editingCard=edit;
    pickedItem=null;
    find('#picker-title').textContent=edit?'Editar exercício':'Adicionar exercício';
    find('#picker-apply').hidden=!edit;
    find('#picker-apply').disabled=true;
    newExercise.querySelector('[type=submit]').textContent=edit?'Aplicar ao cartão':'Salvar e adicionar à ficha';
    query.value='';
    pickerStatus.textContent='';
    newExercise.reset();
    for(const row of newMedia.children) row.clearPreview();
    newMedia.replaceChildren();
    addNewMedia.hidden=false;
    find('#picker-modes').hidden=false;
    find('#picker-library').hidden=true;
    newExercise.hidden=true;
    openModal(picker);
    if(!libraryLoad) libraryLoad=loadLibrary().then(()=>{libraryReady=true;},()=>{libraryReady=false;}).finally(()=>{
      libraryLoad=null;
      renderCatalog();
    });
  }
  picker.addEventListener('close',()=>{for(const row of newMedia.children) row.clearPreview();});
  function selectPickerMode(manual) {
    find('#picker-modes').hidden=true;
    find('#picker-library').hidden=manual;
    newExercise.hidden=!manual;
    (manual?newExercise.elements.name:query).focus();
  }
  function insertExercise(id) {
    if(!picker.open) return;
    pickTarget(id);
    picker.close();
    dirty=true;
    showStatus(editingCard?'Exercício substituído com sucesso!':'Exercício adicionado com sucesso!','success');
  }
  function stageExercise(name, notes, media, reusable) {
    const id=crypto.randomUUID();
    staged.set(id,{id,name,instructions:notes,media,reusable});
    return id;
  }
  find('#picker-apply').addEventListener('click',()=>{
    if(pickedItem) insertExercise(pickedItem.id);
  });
  function renderCatalog() {
    const tokens=normalize(query.value).split(/\s+/).filter(Boolean);
    const results=find('#catalog-results');
    const status=find('#catalog-status');
    results.replaceChildren();
    if(!tokens.length) { status.textContent=''; return; }
    if(libraryLoad || !libraryReady) {
      status.textContent=libraryLoad?'Carregando sugestões…':'Não foi possível atualizar a biblioteca. Reabra a busca para tentar novamente.';
      return;
    }
    const suggestions=exercises.filter(item=>item.is_reusable && !item.archived_at && matchesExercise(item,tokens)).slice(0,12);
    for(const item of suggestions) {
      const row=element('li');
      const choice=button(row,item.name,()=>{
        if(!editingCard) {insertExercise(item.id);return;}
        pickedItem=item;
        find('#picker-apply').disabled=false;
        for(const option of results.querySelectorAll('button')) option.setAttribute('aria-pressed',String(option===choice));
      });
      if(editingCard) choice.setAttribute('aria-pressed',String(pickedItem===item));
      results.append(row);
    }
    status.textContent=suggestions.length?'':'Nenhum exercício encontrado.';
  }
  find('#pick-library-mode').addEventListener('click',()=>{
    selectPickerMode(false);
    renderCatalog();
  });
  query.addEventListener('input',()=>{
    pickedItem=null;
    find('#picker-apply').disabled=true;
    renderCatalog();
  });
  find('#pick-new-mode').addEventListener('click',()=>selectPickerMode(true));
  addNewMedia.addEventListener('click',()=>addMedia({},newMedia,addNewMedia));
  handleSubmit(newExercise,values=>run(async()=>{
    try {
      const name=blank(values.get('name'));
      if(!name) {pickerStatus.textContent='Informe o nome do exercício.';return;}
      const media=newMedia.firstElementChild ? [await newMedia.firstElementChild.readMedia()] : [];
      insertExercise(stageExercise(name,blank(values.get('notes')),media,values.has('reusable')));
    } catch {pickerStatus.textContent='Confira o nome e, se houver mídia, use GIF ou MP4 com até 10 MB.';}
  }));
  function refreshDay() {
    [...find('#days').children].forEach((day,index)=>{
      day.hidden=index!==selectedDay-1;
      find('#week').children[index]?.setAttribute('aria-pressed',String(!day.hidden));
    });
    visibleDay()?.refreshCount();
  }

  weekdays.forEach((name,index)=>{
    const tab=button(find('#week'),['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'][index],()=>{
      selectedDay=index+1;
      refreshDay();
    });
    tab.setAttribute('aria-label',name);
  });

  async function openMedia(card, opener) {
    mediaTarget=card;
    find('#media-title').textContent=card.name.value || 'Demonstrações';
    find('#media-status').textContent='';
    const list=find('#card-media');
    list.replaceChildren();
    const add=find('#card-add-media');
    add.hidden=false;
    const [first]=card.media ?? await card.getMedia();
    if(first) addMedia(first,list,add);
    openModal(mediaDialog,opener);
  }
  mediaDialog.addEventListener('close',()=>{
    for(const row of find('#card-media').children) row.clearPreview();
  });
  find('#card-add-media').addEventListener('click',()=>{
    const list=find('#card-media');
    addMedia({},list,find('#card-add-media'));
  });
  find('#card-save-media').addEventListener('click',()=>{
    if(![...find('#card-media').querySelectorAll('input, select')].every(control=>control.reportValidity())) return;
    void run(async()=>{
      try {
        mediaTarget.media=await Promise.all([...find('#card-media').children].map(row=>row.readMedia()));
      } catch {
        find('#media-status').textContent='Não foi possível aplicar. Use GIF ou MP4 com até 10 MB.';
        return;
      }
      dirty=true;
      mediaDialog.close();
      showStatus('Demonstrações aplicadas. Salve o rascunho.');
    });
  });

  function addBlock(parent, records, group = null) {
    const block=element('fieldset');
    block.className='workout-card';
    block.append(element('legend',group?'Bi-set':'Exercício'));
    const cards=records.map((record,index)=>{
      const row=element('div');
      row.className='workout-item';
      const source=()=>staged.get(record.exercise_id) || exercises.find(item=>item.id===record.exercise_id);
      const original=record.exercise_name || source()?.name || '';
      const name=field(row,group?'Exercício '+(index===0?'A':'B'):'Exercício',input('text',original));
      name.required=true;
      name.maxLength=150;
      function replaceExercise(id) {
        record.exercise_id=id;
        record.exercise_instructions=null;
        record.demonstrations=null;
        record.reloadExercise=true;
        name.value=source()?.name || '';
        execution.value=source()?.instructions ?? '';
        syncLibraryOption();
        card.media=undefined;
      }
      const metrics=element('div');
      metrics.className='workout-metrics';
      row.append(metrics);
      const sets=field(metrics,'Séries',input('number',record.sets ?? 3));
      const reps=field(metrics,'Repetições',input('text',record.reps_min===record.reps_max && record.reps_min
        ? record.reps_min : (record.reps_min ?? 8)+'–'+(record.reps_max ?? 12)));
      const rest=field(metrics,'Descanso (s)',input('number',record.rest_seconds ?? (group && index===0 ? 0:60)));
      reps.pattern='[0-9]{1,5}([–\\-][0-9]{1,5})?';
      reps.title='Exemplo: 10 ou 10–12';
      reps.required=true;
      for(const control of [sets,rest]) {control.required=true;control.max=32767;}
      sets.min=1;
      rest.min=0;
      const notes=field(row,'Observações opcionais',element('textarea'));
      notes.value=record.instructions || '';
      notes.maxLength=4000;
      const execution=field(row,'Instruções de execução (opcional)',element('textarea'));
      execution.value=record.id ? record.exercise_instructions ?? '' : source()?.instructions ?? '';
      execution.maxLength=4000;
      button(row,'Limpar instruções',()=>{
        execution.value='';
        execution.dispatchEvent(new Event('input',{bubbles:true}));
        execution.focus();
      }).className='exercise-accent';
      const updateLibrary=field(row,'Atualizar instruções na biblioteca',input('checkbox'));
      function syncLibraryOption() {
        updateLibrary.checked=false;
        updateLibrary.closest('label').hidden=!source()?.is_reusable || Boolean(source()?.archived_at);
      }
      syncLibraryOption();
      const card={name,getMedia:()=>record.demonstrations ?? exerciseDemos(record.exercise_id)};
      const play=button(row,'▶',()=>run(()=>openMedia(card,play)));
      play.className='card-play';
      play.setAttribute('aria-label','Configurar demonstrações'+(group?' do exercício '+(index===0?'A':'B'):''));
      const edit=button(row,'Editar',()=>openPicker(replaceExercise,true));
      edit.className='exercise-accent';
      edit.setAttribute('aria-label',group?'Editar exercício '+(index===0?'A':'B'):'Editar exercício');
      block.append(row);
      return {card,record,source,sets,reps,rest,notes,execution,updateLibrary};
    });
    block.getItems=()=>cards.map(({card,record,sets,reps,rest,notes,execution,updateLibrary})=>{
      const [min,max=min]=reps.value.split(/[-–]/).map(Number);
      return {id:record.id || null,exerciseId:record.exercise_id,groupKey:group,name:card.name.value,
        sets:Number(sets.value),repsMin:min,repsMax:max,restSeconds:Number(rest.value),instructions:blank(notes.value),
        executionInstructions:blank(execution.value),updateLibrary:updateLibrary.checked,reloadExercise:Boolean(record.reloadExercise)};
    });
    block.getPreviewItems=()=>block.getItems().map((item,index)=>({...item,
      observations:item.instructions,
      getMedia:async()=> (cards[index].card.media ?? await cards[index].card.getMedia()).slice(0,1)}));
    block.saveItems=async()=>{
      const items=block.getItems();
      for(const [index,{card,source}] of cards.entries()){
        const item=items[index];
        const name=blank(item.name);
        const media=card.media ?? await card.getMedia();
        const sourceDraft=staged.get(item.exerciseId);
        if(sourceDraft || !item.exerciseId || card.media || ((!item.id || item.reloadExercise) && media.length>1)) {
          const savedMedia=await Promise.all(media.slice(0,1).map(async ({file,path,...entry})=>({
            ...entry,path:file?await upload(file,entry.format,true):path,
          })));
          if(sourceDraft || !item.exerciseId) {
            item.newExercise={name:sourceDraft?.name || name,notes:source()?.instructions ?? null,
              media:savedMedia,reusable:sourceDraft?.reusable ?? false};
            item.exerciseId=null;
          } else {
            item.media=savedMedia;
          }
        }
      }
      return items;
    };
    const actions=element('div');
    actions.className='workout-actions';
    button(actions,'Mover acima',()=>{block.previousElementSibling?.before(block);dirty=true;refreshDay();});
    button(actions,'Mover abaixo',()=>{block.nextElementSibling?.after(block);dirty=true;refreshDay();});
    button(actions,'Remover cartão',async event=>{
      if(await confirmAction('Remover este cartão do rascunho?',event.currentTarget)) {
        block.remove();dirty=true;refreshDay();
        showStatus('Exercício removido com sucesso!','success');
      }
    });
    block.append(actions);
    parent.append(block);
    refreshDay();
  }

  function addDay(weekday, record = {}) {
    const day=element('div');
    day.append(element('h3',weekdays[weekday-1]));
    const count=element('p');
    day.append(count);
    const rest=field(day,'Dia de descanso',input('checkbox'));
    rest.checked=record.is_rest ?? !record.weekday;
    const content=element('div');
    const muscle=field(content,'Grupo muscular',input('text',record.muscle_group));
    muscle.maxLength=150;
    const blocks=element('div');
    blocks.className='workout-blocks';
    content.append(blocks);
    const actions=element('div');
    actions.className='workout-actions';
    button(actions,'Adicionar exercício',()=>openPicker(id=>{
      enableTraining();
      addBlock(blocks,[{exercise_id:id}]);
    }));
    button(actions,'Adicionar Bi-set',()=>{
      enableTraining();
      addBlock(blocks,[{},{}],crypto.randomUUID());
      dirty=true;
    });
    day.append(content,actions);
    const refresh=()=>{
      content.hidden=rest.checked;
      for(const control of content.querySelectorAll('input, select, textarea')) control.disabled=rest.checked;
      muscle.required=!rest.checked;
      day.refreshCount();
    };
    function enableTraining(){ if(rest.checked) {rest.checked=false;dirty=true;refresh();} }
    rest.addEventListener('change',refresh);
    const items=record.workout_exercises || [];
    for(let index=0;index<items.length;index++) {
      const item=items[index];
      if(item.group_key && items[index+1]?.group_key===item.group_key) addBlock(blocks,[item,items[++index]],item.group_key);
      else addBlock(blocks,[item]);
    }
    day.refreshCount=()=>{
      let number=0;
      for(const block of blocks.children) {
        block.querySelector('legend').textContent=(++number)+'. '+(block.getItems().length===2?'Bi-set':'Exercício');
      }
      const total=rest.checked?0:[...blocks.children].reduce((sum,block)=>sum+block.getItems().length,0);
      count.textContent=total+' '+(total===1?'exercício':'exercícios');
    };
    day.getDay=()=>({weekday,rest:rest.checked,muscleGroup:rest.checked?null:blank(muscle.value),
      items:rest.checked?[]:[...blocks.children].flatMap(block=>block.getItems())});
    day.getPreviewDay=()=>({...day.getDay(),items:rest.checked?[]:
      [...blocks.children].flatMap(block=>block.getPreviewItems())});
    day.saveDay=async()=>({...day.getDay(),items:rest.checked?[]:
      (await Promise.all([...blocks.children].map(block=>block.saveItems()))).flat()});
    find('#days').append(day);
    refresh();
  }

  async function openWorkout() {
    selectedDraft=versions.find(row=>row.id===workout.value);
    const immutable=Boolean(selectedDraft?.published_at);
    builder.hidden=immutable || !student.value;
    find('#duplicate').hidden=!immutable;
    find('#publish').hidden=!selectedDraft || immutable;
    const publishInvite=find('#publish-invite');
    publishInvite.hidden=true;
    if(openInvite && selectedDraft && !immutable && student.value) {
      const learner=student.value;
      const profile=await callStudent('perfis/'+learner);
      if(student.value===learner) publishInvite.hidden=profile.linked || Boolean(profile.invite);
    }
    find('#days').replaceChildren();
    selectedDay=1;
    builder.elements.title.value=selectedDraft?.title || '';
    builder.elements.goal.value=selectedDraft?.goal || '';
    find('#workout-state').textContent=immutable ?
      (selectedDraft.is_active?'Ficha ativa. Duplique para editar.':'Ficha arquivada. Duplique para editar.') : '';
    dirty=false;
    if (immutable || !student.value) return;
    const days=selectedDraft ? await read(client.from('workout_days').select('weekday,is_rest,muscle_group,workout_exercises(*)')
      .eq('workout_id',selectedDraft.id).order('weekday')) : [];
    for(const day of days) day.workout_exercises.sort((a,b)=>a.position-b.position);
    weekdays.forEach((_,index)=>addDay(index+1,days.find(day=>day.weekday===index+1)));
    refreshDay();
  }
  async function loadWorkouts(selected = '') {
    const person=people.find(row=>row.id===student.value);
    versions=person ? await read(client.from('workouts').select('id,title,goal,updated_at,published_at,is_active')
      .eq('student_id',person.id).order('updated_at',{ascending:false})) : [];
    choices(workout,[['','Nova ficha'],...versions.map(row=>[row.id,row.title+' · '+(row.is_active?'Ativa':row.published_at?'Arquivada':'Rascunho')])],selected);
    await openWorkout();
  }
  async function loadStudents(selected = '') {
    people=await read(client.from('students').select('id,first_name').is('archived_at',null).order('first_name'));
    selectStudents(student,people,selected);
    await loadWorkouts();
  }
  let viewedStudent='';
  let viewedWorkout='';
  async function changeView(control,previous,action) {
    if(dirty && !await confirmAction('Descartar as mudanças deste rascunho?',control)) {
      control.value=previous;
      return;
    }
    void run(async()=>{
      await action();
      staged.clear();
      viewedStudent=student.value;
      viewedWorkout=workout.value;
    });
  }
  student.addEventListener('change',()=>changeView(student,viewedStudent,()=>loadWorkouts()));
  workout.addEventListener('change',()=>changeView(workout,viewedWorkout,openWorkout));
  window.addEventListener('beforeunload',event=>{
    if(dirty) event.preventDefault();
  });
  builder.addEventListener('input',()=>{dirty=true;});
  builder.noValidate=true;
  handleSubmit(builder, values=>run(async()=>{
    if(!validateDraft()) return;
    const updated=Boolean(selectedDraft?.id);
    showStatus('Salvando ficha...');
    const saved=await rpc('save_workout_draft',{
      target:selectedDraft?.id || null, learner:student.value, expected_update:selectedDraft?.updated_at || null,
      draft_title:blank(values.get('title')),draft_goal:blank(values.get('goal')),
      days:await Promise.all([...find('#days').children].map(row=>row.saveDay())),
    });
    staged.clear();
    await loadLibrary();
    await loadWorkouts(saved);
    viewedWorkout=workout.value;
    showStatus(updated?'Ficha atualizada com sucesso!':'Ficha salva com sucesso!','success');
  }));
  function validateDraft() {
    for(const control of [builder.elements.title,builder.elements.goal]) if(!control.reportValidity()) return false;
    for(const [index,day] of [...find('#days').children].entries()) {
      const invalid=[...day.querySelectorAll('input, textarea, select')].find(control=>!control.validity.valid);
      const data=day.getDay();
      if(invalid || (!data.rest && !data.items.length) || data.items.some(item=>item.repsMin<1 || item.repsMax<item.repsMin || item.repsMax>32767)) {
        selectedDay=index+1;
        refreshDay();
        if(invalid) invalid.reportValidity();
        else showStatus('Confira os exercícios e as repetições de '+weekdays[index]+'.','warning');
        return false;
      }
    }
    return true;
  }
  async function publish(withInvite,opener) {
    if (dirty) {showStatus('Salve o rascunho antes de ativar.','warning'); return;}
    if (busy || !selectedDraft || !await confirmAction('Ativar esta ficha e arquivar a anterior?',opener)) return;
    return run(async()=>{
      showStatus('Publicando ficha...');
      const learner=student.value;
      const saved=await rpc('publish_workout',{draft_id:selectedDraft.id,expected_active_id:versions.find(row=>row.is_active)?.id || null});
      await loadWorkouts(saved);
      viewedWorkout=workout.value;
      showStatus('Ficha publicada com sucesso!','success');
      if(withInvite && openInvite) {
        const profile=await callStudent('perfis/'+learner);
        if(profile.linked || profile.invite) {
          showStatus('Ficha publicada. O aluno já possui uma conta ou um convite válido.');
          return;
        }
        openInvite(profile,workout);
      }
    });
  }
  find('#publish').addEventListener('click',event=>publish(false,event.currentTarget));
  find('#publish-invite').addEventListener('click',event=>publish(true,event.currentTarget));
  find('#duplicate').addEventListener('click',()=>run(async()=>{
    if (selectedDraft?.published_at) {
      await loadWorkouts(await rpc('duplicate_workout',{source_id:selectedDraft.id}));
      viewedWorkout=workout.value;
    }
  }));

  const viewer=find('#workout-preview');
  const viewerDialog=find('#learner-preview');
  let frameData;
  let mediaPaths=[];
  const frameUrls=new Set();
  viewerDialog.addEventListener('close',()=>{
    frameData=null;
    mediaPaths=[];
    viewer.removeAttribute('src');
    for(const url of frameUrls) URL.revokeObjectURL(url);
    frameUrls.clear();
  });
  window.addEventListener('message',async event=>{
    if(event.origin!==location.origin || event.source!==viewer.contentWindow || !frameData) return;
    if(event.data?.type==='training-preview-ready') {
      viewer.contentWindow.postMessage({type:'training-preview',sheet:frameData},location.origin);
      return;
    }
    if(event.data?.type!=='training-media') return;
    const {item,index,request}=event.data;
    const path=Number.isInteger(item) && Number.isInteger(index) && mediaPaths[item]?.[index];
    if(!path) return;
    const current=frameData;
    let url=null;
    try {
      const blob=path instanceof Blob ? path : await readMedia(path);
      if(current!==frameData) return;
      url=URL.createObjectURL(blob);
      frameUrls.add(url);
    } catch {}
    if(current===frameData) viewer.contentWindow.postMessage({type:'training-media-result',request,url},location.origin);
  });
  find('#preview-workout').addEventListener('click',()=>run(async()=>{
    mediaPaths=[];
    const days=await Promise.all([...find('#days').children].map(async row=>{
      const {items,...day}=row.getPreviewDay();
      const exercises=await Promise.all(items.map(async ({getMedia,...item})=>{
        const demos=await getMedia();
        const id=mediaPaths.push(demos.map(media=>media.file || media.path))-1;
        return {...item,demonstrations:demos.map(({path,file,...media},index)=>({...media,item:id,index}))};
      }));
      return {...day,exercises};
    }));
    await loadBrand();
    let savedLogo;
    if(settings?.logo_path) {
      try {
        savedLogo=URL.createObjectURL(await readMedia(settings.logo_path));
        frameUrls.add(savedLogo);
      } catch {}
    }
    frameData={days,selectedDay,appearance:currentMode(),
      studentName:people.find(row=>row.id===student.value)?.first_name || 'Aluno',
      goal:builder.elements.goal.value,brand:{
        name:settings?.brand_name || 'TRAINING',subtitle:settings?.subtitle || 'Personal Trainer',
        trainerName:settings?.trainer_display_name || '',logoPath:savedLogo,
        darkPalette:settings?.dark_palette,lightPalette:settings?.light_palette,
      }};
    viewer.src='./vista/';
    openModal(viewerDialog,find('#preview-workout'));
  }));

  async function loadBrand() {
    settings=await read(client.from('brand_settings').select('brand_name,subtitle,trainer_display_name,logo_path,light_palette,dark_palette')
      .eq('trainer_id',owner).maybeSingle());
    applyBrandTheme(settings);
  }

  await auth();
  owner=(await read(client.from('trainers').select('id').single())).id;
  const selectedStudent=new URLSearchParams(location.search).get('aluno') || '';
  await Promise.all([loadStudents(selectedStudent),loadLibrary(),loadBrand()]);
  viewedStudent=student.value;
  viewedWorkout=workout.value;
  connectHelp();
  workspace.hidden=false;
  showStatus('');
  watchAdminActivity(()=>{
    workspace.hidden=true;
    find('.invitation-dialog[open]')?.close();
    void auth().catch(error=>showStatus(error.message));
  });
  client.auth.onAuthStateChange(event=>{
    if (event==='SIGNED_OUT') {
      workspace.hidden=true;
      find('.invitation-dialog[open]')?.close();
      showStatus('Sua sessão terminou. Entre novamente.');
    }
  });
}

start().catch(()=>showStatus('Painel indisponível. Verifique sua sessão e a versão do banco.'));
