// Browser extension platform: chrome.storage.local for the cache and the optional token.
(() => {
  const api = typeof browser !== 'undefined' ? browser : chrome;
  const store = api.storage.local;
  const platform = {
    get: (key) => new Promise((resolve) => store.get(key, (v) => resolve(v ? v[key] : undefined))),
    set: (key, value) => new Promise((resolve) => store.set({ [key]: value }, () => resolve())),
    token: () => new Promise((resolve) => store.get('token', (v) => resolve((v && v.token) || ''))),
  };
  RepoAge.start(platform);
})();
