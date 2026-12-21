// Firefox only. The token is handed to content scripts only while the optional "authentication information"
// data consent is granted (checked on every request), and forgotten with every cached result when it is withdrawn.
const CONSENT = { data_collection: ['authenticationInfo'] };

async function forget() {
  const keys = Object.keys(await browser.storage.local.get(null)).filter((k) => k === 'token' || k.startsWith('repo-age:'));
  await browser.storage.local.remove(keys);
}

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'repo-age:token' || sender.id !== browser.runtime.id) return undefined;
  return (async () => {
    const granted = await browser.permissions.contains(CONSENT).catch(() => false);
    if (!granted) return { token: '' };
    return { token: (await browser.storage.local.get('token')).token || '' };
  })();
});

browser.permissions.onRemoved.addListener(async (removed) => {
  if ((removed.data_collection || []).includes('authenticationInfo')) await forget();
});
