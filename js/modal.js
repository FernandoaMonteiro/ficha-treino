const stack = [];
const closeHandlers = new WeakMap();

function updateBackdrops() {
  for (const [index, dialog] of stack.entries()) {
    dialog.toggleAttribute('data-modal-covered',index<stack.length-1);
  }
}

export function openModal(dialog, opener = document.activeElement) {
  if (dialog.open) return;
  const {scrollX,scrollY}=window;
  const previous=closeHandlers.get(dialog);
  if (previous) {
    dialog.removeEventListener('close',previous);
    stack.splice(stack.indexOf(dialog),1);
  }
  stack.push(dialog);
  updateBackdrops();
  dialog.showModal();
  function onClose() {
    if (dialog.open) return;
    dialog.removeEventListener('close',onClose);
    closeHandlers.delete(dialog);
    stack.splice(stack.indexOf(dialog),1);
    dialog.removeAttribute('data-modal-covered');
    updateBackdrops();
    if (opener?.isConnected) opener.focus({preventScroll:true});
    if (!stack.length && (window.scrollX!==scrollX || window.scrollY!==scrollY)) window.scrollTo(scrollX,scrollY);
  }
  closeHandlers.set(dialog,onClose);
  dialog.addEventListener('close',onClose);
}

let confirmation;
export function confirmAction(message, opener = document.activeElement) {
  if (!confirmation) {
    confirmation=document.createElement('dialog');
    confirmation.className='confirmation-dialog';
    confirmation.setAttribute('aria-labelledby','confirmation-heading');
    confirmation.setAttribute('aria-describedby','confirmation-message');
    confirmation.innerHTML=`
      <h2 id="confirmation-heading">Confirmar ação</h2>
      <p id="confirmation-message"></p>
      <form method="dialog" class="workout-actions">
        <button value="cancel" autofocus>Cancelar</button>
        <button value="confirm">Confirmar</button>
      </form>`;
    document.body.append(confirmation);
  }
  if (confirmation.open) return Promise.resolve(false);
  confirmation.querySelector('#confirmation-message').textContent=message;
  confirmation.returnValue='cancel';
  return new Promise(resolve=>{
    openModal(confirmation,opener);
    confirmation.addEventListener('close',()=>resolve(confirmation.returnValue==='confirm'),{once:true});
  });
}
