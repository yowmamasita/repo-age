// Browser extension platform: storage.local (promise API: Chrome MV3, Firefox, Safari) for the cache and token.
// In a private/incognito window nothing is written: the cache lives in memory for that page only.
// (Safari before 18 cannot tell private windows apart; see PRIVACY.md.)
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const store = api.storage.local;
  const isPrivate = !!api.extension?.inIncognitoContext;
  const memory = new Map();
  const platform = isPrivate
    ? {
        get: async (key) => memory.get(key),
        set: async (key, value) => { memory.set(key, value); },
      }
    : {
        get: async (key) => (await store.get(key))[key],
        set: (key, value) => store.set({ [key]: value }),
        keys: async () => Object.keys(await store.get(null)),
        remove: (keys) => store.remove(keys),
      };
  // Firefox: the background page hands out the token only while data consent ("authentication information")
  // is granted, checked on every call. Chrome and Safari have no background page and read storage directly.
  let viaBackground = true;
  platform.token = async () => {
    if (viaBackground) {
      try {
        const r = await api.runtime.sendMessage({ type: 'repo-age:token' });
        if (r && typeof r.token === 'string') return r.token;
      } catch { /* no background page here */ }
      viaBackground = false;
    }
    return (await store.get('token')).token || '';
  };
  platform.tokenHelp = 'Add a GitHub token in the Repo Age options to raise it to 5,000 an hour.';
  RepoAge.start(platform);
})();
