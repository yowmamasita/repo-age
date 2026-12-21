// Userscript platform: the manager's isolated storage (GM.* or GM_*). Without it, or in a private window,
// results are cached in memory for the current page only; nothing goes into github.com's localStorage.
(() => {
  const gm4 = typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function' ? GM : null;
  const gm3 = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const info = (typeof GM_info !== 'undefined' && GM_info) || (gm4 && gm4.info) || {};
  const isPrivate = info.isIncognito === true;
  const memory = new Map();
  let platform;
  if ((gm4 || gm3) && isPrivate) {
    // Private window: read a saved token, write nothing.
    platform = {
      get: async (k) => memory.get(k),
      set: async (k, v) => { memory.set(k, v); },
      token: async () => ((gm4 ? await gm4.getValue('repo-age:token') : GM_getValue('repo-age:token')) || ''),
      tokenHelp: 'Set a GitHub token from the userscript manager menu in a normal window to raise it to 5,000 an hour.',
    };
  } else if (gm4 || gm3) {
    const get = async (k) => (gm4 ? gm4.getValue(k) : GM_getValue(k));
    const set = async (k, v) => (gm4 ? gm4.setValue(k, v) : GM_setValue(k, v));
    const del = async (k) => (gm4 && gm4.deleteValue ? gm4.deleteValue(k) : typeof GM_deleteValue === 'function' ? GM_deleteValue(k) : undefined);
    const list = async () => (gm4 && gm4.listValues ? gm4.listValues() : typeof GM_listValues === 'function' ? GM_listValues() : []);
    platform = {
      get, set,
      keys: list,
      remove: async (keys) => { for (const k of keys) await del(k); },
      token: async () => (await get('repo-age:token')) || '',
      tokenHelp: '',
    };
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
        // drop cached results from the previous token
        const keys = (await list()).filter((k) => k.startsWith('repo-age:') && k !== 'repo-age:token');
        await platform.remove(keys);
      });
    }
  } else {
    platform = {
      get: async (k) => memory.get(k),
      set: async (k, v) => { memory.set(k, v); },
      token: async () => '',
      tokenHelp: 'Your userscript manager gives this script no storage, so a token cannot be saved.',
    };
  }
  RepoAge.start(platform);
})();
