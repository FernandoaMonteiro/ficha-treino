import { supabaseConfig } from './config.js';
import { createAuthClient, getAdminAccess, readResult, watchAdminActivity } from './access.js';
import { matchesExercise, normalize } from './ajuda.js';
import { handleSubmit, showStatus } from './ui.js';
import { createExerciseMedia } from './exercise-media.js';
import { applyBrandTheme } from './theme.js';
import { confirmAction, openModal } from '../js/modal.js';

const view=document.querySelector('#library-view');
const query=document.querySelector('#library-query');
const results=document.querySelector('#library-results');
const editor=document.querySelector('#library-editor');
const form=document.querySelector('#library-form');
const mediaRoot=document.querySelector('#library-media');
const addMediaButton=document.querySelector('#library-add-media');
const editorStatus=document.querySelector('#library-editor-status');
const retire=document.querySelector('#library-retire');

async function initialize() {
  const client=createAuthClient(supabaseConfig);
  if (!supabaseConfig.trainingEditor || (await getAdminAccess(client)).state!=='authorized') {
    throw new Error('Sessão administrativa indisponível.');
  }
  const {id:owner}=readResult(await client.from('trainers').select('id').single());
  const settings=readResult(await client.from('brand_settings').select('light_palette,dark_palette').maybeSingle());
  applyBrandTheme(settings);
  const {addMedia,upload}=createExerciseMedia(client,()=>owner);
  let exercises=[];
  let current=null;
  let loading=false;
  let saving=false;
  let active=true;
  let originalMedia=[];
  async function loadExercises() {
    const entries=[];
    const pageSize=500;
    for(let start=0;;start+=pageSize) {
      const page=readResult(await client.from('exercises').select('id,name,instructions,updated_at,synonyms')
        .eq('is_reusable',true).is('archived_at',null).order('name').order('id').range(start,start+pageSize-1));
      entries.push(...page);
      if(page.length<pageSize) break;
    }
    exercises=entries;
    document.querySelector('#library-count').textContent=exercises.length+' '+(exercises.length===1?'exercício cadastrado':'exercícios cadastrados');
    render();
  }
  function render() {
    const tokens=normalize(query.value).split(/\s+/).filter(Boolean);
    const matches=tokens.length ? exercises.filter(item=>matchesExercise(item,tokens)) : [];
    results.replaceChildren(...matches.map(item=>{
      const row=document.createElement('li');
      const title=document.createElement('strong');
      title.textContent=item.name;
      row.append(title);
      if(item.instructions) {
        const notes=document.createElement('p');
        notes.textContent=item.instructions;
        row.append(notes);
      }
      const edit=document.createElement('button');
      edit.type='button';
      edit.className='exercise-accent library-edit';
      edit.textContent='Editar';
      edit.setAttribute('aria-label','Editar '+item.name);
      edit.addEventListener('click',()=>void openEditor(item,edit));
      row.append(edit);
      return row;
    }));
    results.hidden=!matches.length;
  }
  function clearMedia() {
    for(const row of mediaRoot.children) row.clearPreview();
    mediaRoot.replaceChildren();
    addMediaButton.hidden=false;
  }
  async function openEditor(item,opener) {
    if(editor.open || loading || !active) return;
    loading=true;
    try {
      form.reset();
      clearMedia();
      current=item;
      retire.hidden=!item;
      originalMedia=item?readResult(await client.from('exercise_demonstrations')
        .select('object_path,format,title,description').eq('exercise_id',item.id).order('position')):[];
      if(!active) return;
      const first=originalMedia[0];
      if(first) addMedia({...first,path:first.object_path},mediaRoot,addMediaButton);
      form.elements.name.value=item?.name || '';
      form.elements.notes.value=item?.instructions || '';
      editorStatus.textContent=originalMedia.length>1?'Ao salvar, a biblioteca ficará com uma demonstração. As fichas publicadas mantêm suas mídias.':'';
      document.querySelector('#library-title').textContent=item?'Editar exercício':'Adicionar exercício';
      openModal(editor,opener);
      form.elements.name.focus({preventScroll:true});
    } catch {showStatus('Não foi possível carregar este exercício.');}
    finally {loading=false;}
  }
  document.querySelector('#library-add').addEventListener('click',event=>void openEditor(null,event.currentTarget));
  document.querySelector('#library-close').addEventListener('click',()=>{if(!saving) editor.close();});
  editor.addEventListener('cancel',event=>{if(saving) event.preventDefault();});
  editor.addEventListener('close',clearMedia);
  addMediaButton.addEventListener('click',()=>addMedia({},mediaRoot,addMediaButton));
  retire.addEventListener('click',async()=>{
    if(saving || !active || !current) return;
    if(!await confirmAction('Retirar este exercício das próximas seleções? As fichas existentes serão preservadas.',retire) || !active) return;
    saving=true;
    try {
      readResult(await client.rpc('retire_library_exercise',{
        exercise_key:current.id,expected_update:current.updated_at,
      }));
      editor.close();
      await loadExercises();
      showStatus('Exercício excluído com sucesso!','success');
    } catch {
      if(editor.open) editorStatus.textContent='Não foi possível retirar. Reabra a edição para carregar os dados atuais.';
      else showStatus('Exercício retirado. Reabra a biblioteca para atualizar a lista.');
    } finally {saving=false;}
  });
  handleSubmit(form,async values=>{
    if(saving || !active) return;
    saving=true;
    editorStatus.textContent='';
    try {
      const name=String(values.get('name') || '').trim();
      if(!name) {editorStatus.textContent='Informe o nome do exercício.';return;}
      if(exercises.some(item=>item.id!==current?.id && normalize(item.name)===normalize(name)) &&
          (!current || normalize(current.name)!==normalize(name))) {
        editorStatus.textContent='Já existe um exercício com esse nome.';
        return;
      }
      const media=[];
      if(mediaRoot.firstElementChild) {
        const {file,path,...entry}=mediaRoot.firstElementChild.readMedia();
        media.push({...entry,path:file?await upload(file,entry.format,true):path});
      }
      readResult(await client.rpc('save_reusable_exercise',{
        exercise_key:current?.id || null,expected_update:current?.updated_at || null,
        exercise_name:name,notes:String(values.get('notes') || '').trim() || null,media,
      }));
      const updated=Boolean(current);
      editor.close();
      showStatus(updated?'Exercício atualizado com sucesso!':'Exercício cadastrado com sucesso!','success');
      await loadExercises();
    } catch(error) {
      const message=error.code==='23505'?'Já existe um exercício com esse nome.':
        error.code==='40001'?'O exercício mudou. Feche e abra a edição para carregar os dados atuais.':
          'Não foi possível salvar. Confira os dados e use GIF ou MP4 de até 10 MB.';
      if(editor.open) editorStatus.textContent=message;
      else showStatus('Exercício salvo. Reabra a biblioteca para atualizar a lista.');
    } finally {saving=false;}
  });
  query.addEventListener('input',render);
  await loadExercises();
  view.hidden=false;
  showStatus('');
  function close() {
    active=false;
    if(editor.open) editor.close();
    view.hidden=true;
    query.value='';
    results.replaceChildren();
    showStatus('Sua sessão terminou. Entre novamente na área administrativa.');
  }
  watchAdminActivity(close);
  client.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT') close();});
}

initialize().catch(()=>showStatus('Biblioteca indisponível. Verifique sua sessão.'));
