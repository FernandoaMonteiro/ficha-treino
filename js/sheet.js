const entry=document.querySelector('script[data-sheet-module]');
const status=document.querySelector('#sheet-status');
const content=document.querySelector('#sheet-content');
const message=document.querySelector('#sheet-message');

let timeout;
try {
  const startup=async()=>{
    const module=await import(new URL(entry.dataset.sheetModule,location.href));
    await module.ready;
  };
  const deadline=new Promise((_,reject)=>{
    timeout=setTimeout(()=>reject(new Error('Tempo de carregamento excedido.')),15000);
  });
  await Promise.race([startup(),deadline]);
  content.hidden=false;
  status.hidden=true;
} catch {
  message.textContent='Não foi possível carregar sua ficha. Confira sua conexão e tente novamente.';
} finally {
  clearTimeout(timeout);
  content.removeAttribute('aria-busy');
}
