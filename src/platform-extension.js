// Browser extension platform: storage.local (promise API: Chrome MV3, Firefox, Safari) for the cache and token.
// In a private/incognito window nothing is written: the cache lives in memory for that page only.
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
  platform.token = async () => (await store.get('token')).token || '';
  platform.tokenHelp = 'Add a GitHub token in the Repo Age options to raise it to 5,000 an hour.';
  RepoAge.start(platform);
})();
