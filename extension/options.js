const api = globalThis.browser ?? globalThis.chrome;
const store = api.storage.local;
const input = document.getElementById('token');
const status = document.getElementById('status');
const say = (msg) => { status.textContent = msg; setTimeout(() => { status.textContent = ''; }, 2000); };
store.get('token').then((v) => { input.value = v.token || ''; });
document.getElementById('save').addEventListener('click', async () => {
  await store.set({ token: input.value.trim() });
  say('Saved');
});
document.getElementById('clear').addEventListener('click', async () => {
  const keys = Object.keys(await store.get(null)).filter((k) => k.startsWith('repo-age:'));
  await store.remove(keys);
  say(`Cleared ${keys.length}`);
});
