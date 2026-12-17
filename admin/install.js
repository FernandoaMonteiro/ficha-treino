if (window.isSecureContext && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./worker.js',{scope:'./'}).catch(()=>{});
}
