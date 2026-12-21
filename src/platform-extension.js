// Browser extension platform: storage.local (promise API: Chrome MV3, Firefox, Safari) for the cache and token.
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const store = api.storage.local;
  const platform = {
    get: async (key) => (await store.get(key))[key],
    set: (key, value) => store.set({ [key]: value }),
    token: async () => (await store.get('token')).token || '',
  };
  RepoAge.start(platform);
})();
