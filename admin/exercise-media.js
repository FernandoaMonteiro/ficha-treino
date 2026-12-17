import { getActiveAdminSession } from './access.js';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
function field(parent, text, control) {
  const label = element('label', text+' ');
  label.append(control);
  parent.append(label);
  return control;
}
function button(parent, text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click',action);
  parent.append(node);
  return node;
}
function input(type, value = '') {
  const node = element('input');
  node.type = type;
  node.value = value;
  return node;
}
export function createExerciseMedia(client, getOwner) {
  async function upload(file, format, reuse = false) {
    const mime = { gif:'image/gif',mp4:'video/mp4',png:'image/png' }[format];
    if (!mime || file.type !== mime || file.size < 1 || file.size > 10 * 1024 * 1024) throw new Error('Mídia inválida.');
    if(format==='gif' || format==='mp4') {
      const header=new TextDecoder('ascii').decode(await file.slice(0,12).arrayBuffer());
      if(format==='gif' ? !/^GIF8[79]a/.test(header) : header.slice(4,8)!=='ftyp') throw new Error('Mídia inválida.');
    }
    let key=crypto.randomUUID();
    let hashHex;
    if(reuse) {
      const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
      hashHex=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
      const hex=hashHex.slice(0,32);
      key=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    }
    const path=getOwner()+'/'+key+'.'+format;
    const result=await client.storage.from('training-media').upload(path,file,{contentType:mime,upsert:false});
    if(result.error) {
      if(!reuse || ![400,409].includes(Number(result.error.statusCode))) throw result.error;
      const stored=await readMedia(path);
      const expected=new Uint8Array(await file.arrayBuffer());
      const actual=new Uint8Array(await stored.arrayBuffer());
      if(actual.length!==expected.length || !actual.every((byte,index)=>byte===expected[index])) throw result.error;
    }
    if(reuse) {
      const {error}=await client.rpc('register_library_media',{
        object_key:path,content_hash:hashHex,file_name:file.name,media_format:format,
      });
      if(error) throw error;
    }
    return path;
  }

  async function readMedia(path,signal) {
    const session=await getActiveAdminSession(client);
    if(!session) throw new Error('Sessão encerrada.');
    const response=await fetch('/api/admin/midia/'+path.split('/').map(encodeURIComponent).join('/'),{
      headers:{Authorization:'Bearer '+session.access_token},redirect:'error',signal,
    });
    if(!response.ok) throw new Error('Demonstração indisponível.');
    return response.blob();
  }

  function addMedia(existing, root, addControl) {
    if (root.children.length) return;
    addControl.hidden=true;
    const box = element('fieldset');
    box.append(element('legend','Demonstração'));
    let saved=existing;
    const file = field(box,(existing.path || existing.file) ? 'Substituir arquivo' : 'Arquivo GIF ou MP4',input('file'));
    file.accept = 'image/gif,video/mp4';
    file.required = !existing.path && !existing.file;
    box.readMedia = () => {
      const selected=file.files[0] || saved.file;
      const format=selected ? {'image/gif':'gif','video/mp4':'mp4'}[selected.type] : saved.format;
      if(!format || (!selected && !saved.path) || (selected && (!selected.size || selected.size>10*1024*1024))) {
        throw new Error('Selecione um GIF ou MP4 de até 10 MB.');
      }
      return {path:selected ? undefined : saved.path,file:selected,format,title:saved.title || null,description:saved.description || null};
    };
    const preview=element('div');
    preview.className='media-preview';
    preview.setAttribute('role','status');
    const actions=element('div');
    actions.className='media-actions';
    box.append(actions);
    let localUrl;
    let previewRequest=0;
    let previewAbort;
    let previewTrigger;
    const closePreview=button(preview,'Fechar visualização',()=>{
      clearPreview();
      previewTrigger?.focus();
    });
    function clearPreview() {
      previewRequest++;
      previewAbort?.abort();
      preview.replaceChildren();
      if(localUrl) URL.revokeObjectURL(localUrl);
      localUrl=null;
    }
    box.clearPreview=clearPreview;
    file.addEventListener('change',clearPreview);
    async function renderPreview(loadSource,title,trigger,credit) {
      clearPreview();
      const request=previewRequest;
      previewAbort=new AbortController();
      previewTrigger=trigger;
      preview.append(element('p','Carregando demonstração…'),closePreview);
      try {
        const source=await loadSource(previewAbort.signal);
        if(request!==previewRequest) return;
        if(!source) { preview.replaceChildren(element('p','Selecione um arquivo.'),closePreview); return; }
        const player=element(source.type==='video/mp4'?'video':'img');
        if(player.tagName==='VIDEO') { player.controls=true; player.playsInline=true; }
        else player.alt=title || 'Demonstração do exercício';
        player.addEventListener(player.tagName==='VIDEO'?'loadedmetadata':'load',()=>{
          if(request===previewRequest) preview.scrollIntoView({block:'center'});
        },{once:true});
        localUrl=URL.createObjectURL(source);
        player.src=localUrl;
        preview.replaceChildren(player);
        if(credit) preview.append(element('p',credit));
        preview.append(closePreview);
      } catch { if(request===previewRequest) preview.replaceChildren(element('p','Demonstração indisponível.'),closePreview); }
    }
    button(actions,'Visualizar demonstração',event=>{
      void renderPreview(signal=>file.files[0] || saved.file || (saved.path && readMedia(saved.path,signal)),
        saved.title,event.currentTarget,saved.description);
    });
    const library=element('div');
    library.className='media-library';
    library.hidden=true;
    const search=field(library,'Pesquisar mídia',input('search'));
    search.maxLength=100;
    const group=field(library,'Grupo muscular',element('select'));
    group.add(new Option('Todos os grupos',''));
    const results=element('ul');
    results.className='media-results';
    const status=element('p');
    status.setAttribute('role','status');
    const chosen=element('p');
    chosen.setAttribute('role','status');
    let offset=0;
    let request=0;
    const toggle=button(actions,'Selecionar da biblioteca',async()=>{
      library.hidden=!library.hidden;
      toggle.setAttribute('aria-expanded',String(!library.hidden));
      if(library.hidden) {clearPreview();return;}
      search.focus();
      await load();
    });
    toggle.setAttribute('aria-expanded','false');
    button(library,'Pesquisar',()=>{offset=0;void load();});
    const previous=button(library,'Página anterior',()=>{offset=Math.max(0,offset-12);void load();});
    const next=button(library,'Próxima página',()=>{offset+=12;void load();});
    library.append(status,results,previous,next);
    async function load() {
      const current=++request;
      clearPreview();
      previous.disabled=next.disabled=true;
      status.textContent='Buscando mídias…';
      try {
        const {data,error}=await client.rpc('admin_media_page',{
          search_text:search.value,muscle:group.value || null,page_offset:offset,
        });
        if(current!==request) return;
        if(error) throw error;
        const selectedGroup=group.value;
        group.replaceChildren(new Option('Todos os grupos',''),...data.groups.map(item=>new Option(item,item)));
        group.value=selectedGroup;
        const found=data.items;
        results.replaceChildren(...found.map(item=>{
          const row=element('li');
          row.append(element('strong',item.title));
          row.append(element('p',[item.muscle_group || 'Sem grupo muscular',item.format.toUpperCase()].join(' · ')));
          const options=element('div');
          options.className='media-actions';
          row.append(options);
          const view=button(options,'Visualizar',event=>{
            void renderPreview(signal=>readMedia(item.path,signal),item.title,event.currentTarget,item.credit);
            preview.scrollIntoView({block:'nearest'});
          });
          view.setAttribute('aria-label','Visualizar '+item.title);
          const use=button(options,'Usar',()=>{
            clearPreview();
            saved={path:item.path,format:item.format,title:item.title.slice(0,120),description:item.credit || null};
            file.value='';
            file.required=false;
            chosen.textContent='Mídia selecionada. '+item.title;
            library.hidden=true;
            toggle.setAttribute('aria-expanded','false');
            toggle.focus();
          });
          use.setAttribute('aria-label','Usar '+item.title);
          return row;
        }));
        status.textContent=found.length?data.count+' '+(data.count===1?'mídia encontrada':'mídias encontradas')+
          ' · Página '+(offset/12+1)+' de '+Math.ceil(data.count/12):'Nenhuma mídia encontrada.';
        previous.disabled=offset===0;
        next.disabled=offset+12>=data.count;
      } catch {
        if(current!==request) return;
        results.replaceChildren();
        status.textContent='Não foi possível consultar as mídias. Tente pesquisar novamente.';
      }
    }
    group.addEventListener('change',()=>{offset=0;void load();});
    search.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();offset=0;void load();}
    });
    button(actions,'Remover demonstração',()=>{clearPreview();box.remove();addControl.hidden=false;addControl.focus();});
    box.append(chosen,library);
    box.append(preview);
    root.append(box);
  }
  return {upload,readMedia,addMedia};
}
