// Firefox only: when the user withdraws the optional "authentication information" data consent,
// forget the token and every cached result looked up with it.
browser.permissions.onRemoved.addListener(async (removed) => {
  if (!(removed.data_collection || []).includes('authenticationInfo')) return;
  const keys = Object.keys(await browser.storage.local.get(null)).filter((k) => k === 'token' || k.startsWith('repo-age:'));
  await browser.storage.local.remove(keys);
});
