// Userscript platform: GM storage when the manager grants it, localStorage otherwise.
(() => {
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const read = (key) => {
    if (hasGM) return GM_getValue(key);
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : undefined; } catch { return undefined; }
  };
  const write = (key, value) => {
    if (hasGM) return GM_setValue(key, value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  };
  const platform = {
    get: async (key) => read(key),
    set: async (key, value) => write(key, value),
    token: async () => read('repo-age:token') || '',
  };
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Set GitHub token (optional)', () => {
      const t = prompt('GitHub token for Repo Age (raises the API limit from 60 to 5,000 lookups per hour; no scopes needed). Leave empty to remove it.', read('repo-age:token') || '');
      if (t !== null) write('repo-age:token', t.trim());
    });
  }
  RepoAge.start(platform);
})();
