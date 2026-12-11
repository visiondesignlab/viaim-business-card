import { start } from './app.js';

const signedOutKey = 'viaim-card-signed-out';
window.addEventListener('storage', event => {
  if (event.key === signedOutKey && event.newValue && !document.getElementById('sign-out').hidden) {
    location.replace('/?login=signed-out');
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted && localStorage.getItem(signedOutKey) && !document.getElementById('sign-out').hidden) {
    location.replace('/?login=signed-out');
  }
});

start().catch(error => {
  const app = document.getElementById('app');
  app.classList.add('is-blocking');
  app.textContent = error.message;
  app.setAttribute('aria-busy', 'false');
});
