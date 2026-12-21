// Firefox only. The token is handed to content scripts only while the optional "authentication information"
// data consent is granted (checked on every request). Cache writes and consent cleanup run one at a time, so a
// result looked up with a token can't be saved after consent was withdrawn and its data deleted.
const CONSENT = { data_collection: ['authenticationInfo'] };
let chain = Promise.resolve();
const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
const granted = () => browser.permissions.contains(CONSENT).catch(() => false);
// Cache and pause keys carry the token's tag; 'anon' means no token was used.
const usesToken = (key) => { const m = /^repo-age:(?:v\d+|ratelimit):([^:]+)/.exec(key); return !!m && m[1] !== 'anon'; };

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || sender.id !== browser.runtime.id) return undefined;
  if (msg.type === 'repo-age:token') {
    return (async () => ((await granted()) ? { token: (await browser.storage.local.get('token')).token || '' } : { token: '' }))();
  }
  if (msg.type === 'repo-age:set' && typeof msg.key === 'string' && msg.key.startsWith('repo-age:')) {
    return serial(async () => {
      if (usesToken(msg.key) && !(await granted())) return { saved: false };
      if (msg.key.startsWith('repo-age:ratelimit:')) {
        // Pauses from several tabs: the longest one wins (writes here run one at a time).
        const old = (await browser.storage.local.get(msg.key))[msg.key];
        if (old && msg.value && old.expires > msg.value.expires) return { saved: false };
      }
      await browser.storage.local.set({ [msg.key]: msg.value });
      return { saved: true };
    });
  }
  return undefined;
});

browser.permissions.onRemoved.addListener((removed) => {
  if (!(removed.data_collection || []).includes('authenticationInfo')) return;
  serial(async () => {
    // The token and everything looked up with it go; the anonymous rate-limit pause stays.
    const keys = Object.keys(await browser.storage.local.get(null)).filter((k) => k === 'token' || (k.startsWith('repo-age:') && !k.startsWith('repo-age:ratelimit:anon')));
    await browser.storage.local.remove(keys);
  });
});
