// Browser extension platform: storage.local (promise API: Chrome MV3, Firefox, Safari) for the cache and token.
// In a private/incognito window nothing is written: the cache lives in memory for that page only.
// (Safari before 18 cannot tell private windows apart; see PRIVACY.md.)
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const store = api.storage.local;
  // Set to true only in the Firefox build (scripts/build.mjs), where a background page guards the token.
  const firefox = typeof REPO_AGE_FIREFOX !== 'undefined' && REPO_AGE_FIREFOX === true;
  const isPrivate = !!api.extension?.inIncognitoContext;
  const memory = new Map();
  const ask = async (msg) => { try { return await api.runtime.sendMessage(msg); } catch { return undefined; } };
  const platform = isPrivate
    ? {
        get: async (key) => memory.get(key),
        set: async (key, value) => { memory.set(key, value); },
      }
    : {
        get: async (key) => (await store.get(key))[key],
        // Firefox: writes go through the background page, which serializes them with consent cleanup and
        // refuses results looked up with a token once consent is withdrawn.
        set: firefox ? async (key, value) => { await ask({ type: 'repo-age:set', key, value }); } : (key, value) => store.set({ [key]: value }),
        keys: async () => Object.keys(await store.get(null)),
        remove: (keys) => store.remove(keys),
      };
  // Firefox: the token comes only from the background page, which checks data consent on every call; any
  // failure means no token. Chrome and Safari have no consent API and read storage directly.
  platform.token = firefox
    ? async () => { const r = await ask({ type: 'repo-age:token' }); return r && typeof r.token === 'string' ? r.token : ''; }
    : async () => (await store.get('token')).token || '';
  platform.onTokenChange = (cb) => api.storage.onChanged.addListener((changes, area) => { if (area === 'local' && 'token' in changes) cb(); });
  platform.tokenHelp = 'Add a GitHub token in the Repo Age options to raise it to 5,000 an hour.';
  RepoAge.start(platform);
})();
