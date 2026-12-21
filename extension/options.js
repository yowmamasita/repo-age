const api = globalThis.browser ?? globalThis.chrome;
const store = api.storage.local;
const input = document.getElementById('token');
const status = document.getElementById('status');
const isFirefox = typeof browser !== 'undefined' && !!browser.runtime.getBrowserInfo;
const say = (msg) => { status.textContent = msg; setTimeout(() => { status.textContent = ''; }, 2500); };

async function clearCache() {
  // Cached results only: rate-limit pauses stay until they expire, so clearing can't cause more requests.
  const keys = Object.keys(await store.get(null)).filter((k) => k.startsWith('repo-age:') && !k.startsWith('repo-age:ratelimit:'));
  await store.remove(keys);
  return keys.length;
}

store.get('token').then((v) => {
  input.placeholder = v.token ? 'A token is saved. Paste a new one or leave empty and save to remove it.' : 'github_pat_… or ghp_…';
});

document.getElementById('save').addEventListener('click', () => {
  const token = input.value.trim();
  // Firefox asks for consent to send authentication information; the request must happen in the click itself.
  const consent = token && isFirefox
    ? browser.permissions.request({ data_collection: ['authenticationInfo'] }).catch(() => false)
    : Promise.resolve(true);
  consent.then(async (granted) => {
    if (!granted) { say('Not saved: Firefox consent was declined.'); return; }
    if (token) await store.set({ token }); else await store.remove('token');
    await clearCache();
    input.value = '';
    input.placeholder = token ? 'A token is saved. Paste a new one or leave empty and save to remove it.' : 'github_pat_… or ghp_…';
    say(token ? 'Saved' : 'Token removed');
  });
});

document.getElementById('clear').addEventListener('click', async () => {
  say(`Cleared ${await clearCache()} cached entries`);
});
