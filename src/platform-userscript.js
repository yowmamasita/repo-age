// Userscript platform: the manager's isolated storage (GM.* or GM_*) for the token and, in normal windows,
// the cache. Without manager storage, or when the window may be private, results are cached in memory for the
// current page only. Nothing ever goes into github.com's localStorage.
(() => {
  const gm4 = typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function' ? GM : null;
  const gm3 = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const info = (typeof GM_info !== 'undefined' && GM_info) || (gm4 && gm4.info) || {};
  // Only some managers (Tampermonkey, Violentmonkey) report private windows. When a manager doesn't say,
  // treat the window as private: nothing is written that might outlive a private window.
  const isPrivate = info.isIncognito !== false;
  const memory = new Map();
  const inMemory = { get: async (k) => memory.get(k), set: async (k, v) => { memory.set(k, v); } };

  if (!gm4 && !gm3) {
    RepoAge.start({ ...inMemory, token: async () => '', tokenHelp: 'Your userscript manager gives this script no storage, so a token cannot be saved.' });
    return;
  }

  const get = async (k) => (gm4 ? gm4.getValue(k) : GM_getValue(k));
  const set = async (k, v) => (gm4 ? gm4.setValue(k, v) : GM_setValue(k, v));
  const del = async (k) => (gm4 && gm4.deleteValue ? gm4.deleteValue(k) : typeof GM_deleteValue === 'function' ? GM_deleteValue(k) : undefined);
  const canList = !!(gm4 && gm4.listValues) || typeof GM_listValues === 'function';
  const list = async () => (gm4 && gm4.listValues ? gm4.listValues() : typeof GM_listValues === 'function' ? GM_listValues() : []);
  const removeAll = async (keys) => { for (const k of keys) await del(k); };

  const platform = isPrivate
    ? { ...inMemory }
    // Without value listing, `keys` is left out so the core keeps rate-limit pauses in a single readable entry.
    : canList ? { get, set, keys: list, remove: removeAll } : { get, set };
  if (isPrivate) {
    // This window writes nothing. Clear cache formats of earlier versions (v1, v2), which nothing prunes any more;
    // current entries and rate-limit pauses belong to normal windows and stay.
    list().then((keys) => removeAll(keys.filter((k) => /^repo-age:v[12]:/.test(k) || k === 'repo-age:pruned'))).catch(() => {});
  }
  // Token changes: from this tab's menu, and from other tabs where the manager reports value changes.
  const tokenListeners = [];
  platform.onTokenChange = (cb) => { tokenListeners.push(cb); };
  const tokenChanged = () => { for (const cb of tokenListeners) cb(); };
  const watch = gm4 && gm4.addValueChangeListener ? gm4.addValueChangeListener.bind(gm4) : typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null;
  if (watch) { try { watch('repo-age:token', (_k, _old, _new, remote) => { if (remote) tokenChanged(); }); } catch { /* not supported */ } }
  platform.token = async () => (await get('repo-age:token')) || '';

  // The token menu works in every window: saving a token is the user's own action and records no browsing.
  const register = gm4 && gm4.registerMenuCommand ? gm4.registerMenuCommand.bind(gm4) : typeof GM_registerMenuCommand === 'function' ? GM_registerMenuCommand : null;
  platform.tokenHelp = register
    ? 'Set a GitHub token from the userscript manager menu (Repo Age › Set GitHub token) to raise it to 5,000 an hour.'
    : 'Your userscript manager has no script menu, so a token cannot be set.';
  if (register) {
    register('Set GitHub token (optional)', async () => {
      const has = !!(await get('repo-age:token'));
      const t = prompt(`Paste a GitHub token (no scopes needed). It raises the API limit from 60 to 5,000 requests an hour and is sent only to api.github.com.${has ? '\n\nA token is saved. Leave this empty to remove it.' : ''}`, '');
      if (t === null) return;
      await set('repo-age:token', t.trim());
      tokenChanged(); // look the current repository up again with the new token right away
      // dropping cached results from the previous token is best effort
      // (rate-limit pauses stay: they hold whatever token is used)
      try { await removeAll((await list()).filter((k) => k.startsWith('repo-age:') && k !== 'repo-age:token' && !k.startsWith('repo-age:ratelimit:'))); } catch { /* ignore */ }
    });
  }
  RepoAge.start(platform);
})();
