const api = typeof browser !== 'undefined' ? browser : chrome;
const store = api.storage.local;
const input = document.getElementById('token');
const status = document.getElementById('status');
const say = (msg) => { status.textContent = msg; setTimeout(() => { status.textContent = ''; }, 2000); };
store.get('token', (v) => { input.value = (v && v.token) || ''; });
document.getElementById('save').addEventListener('click', () => {
  store.set({ token: input.value.trim() }, () => say('Saved'));
});
document.getElementById('clear').addEventListener('click', () => {
  store.get(null, (all) => {
    const keys = Object.keys(all || {}).filter((k) => k.startsWith('repo-age:'));
    store.remove(keys, () => say(`Cleared ${keys.length}`));
  });
});
