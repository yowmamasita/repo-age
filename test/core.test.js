const test = require('node:test');
const assert = require('node:assert/strict');
const RepoAge = require('../src/core.js');

test('parseRepo accepts repository paths', () => {
  assert.deepEqual(RepoAge.parseRepo('/Kheopsian/Hydranos'), { owner: 'Kheopsian', repo: 'Hydranos' });
  assert.deepEqual(RepoAge.parseRepo('/a/b.js/tree/main/src'), { owner: 'a', repo: 'b.js' });
  assert.deepEqual(RepoAge.parseRepo('/o/r.git'), { owner: 'o', repo: 'r' });
});

test('parseRepo rejects non-repository paths', () => {
  for (const p of ['/', '/torvalds', '/settings/profile', '/orgs/github/people', '/search/x', '/marketplace/actions',
    '/topics/rust', '/notifications/beta', '/o/..', '/-bad/repo', '']) {
    assert.equal(RepoAge.parseRepo(p), null, p);
  }
});

test('lastPage reads rel=last', () => {
  const link = '<https://api.github.com/repositories/1/commits?per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/commits?per_page=1&page=1763>; rel="last"';
  assert.equal(RepoAge.lastPage(link), 1763);
  assert.equal(RepoAge.lastPage(null), null);
  assert.equal(RepoAge.lastPage('<x?page=2>; rel="next"'), null);
});

test('formatAge', () => {
  const now = new Date('2026-12-21T00:00:00Z');
  assert.equal(RepoAge.formatAge('2026-07-28T12:10:12Z', now), '4 mo 22 d');
  assert.equal(RepoAge.formatAge('2024-09-21T00:00:00Z', now), '2 y 3 mo');
  assert.equal(RepoAge.formatAge('2025-12-21T00:00:00Z', now), '1 y');
  assert.equal(RepoAge.formatAge('2026-12-20T18:00:00Z', now), '6 h');
  assert.equal(RepoAge.formatAge('2026-12-10T00:00:00Z', now), '11 d');
  assert.equal(RepoAge.formatAge('2026-12-20T23:30:00Z', now), 'under 1 h');
  assert.equal(RepoAge.formatAge('2027-01-01T00:00:00Z', now), 'just now');
  // month-end anchor: Jan 31 -> Mar 1 is 1 month and 1 day, not 2 months
  assert.equal(RepoAge.formatAge('2026-01-31T00:00:00Z', new Date('2026-03-01T00:00:00Z')), '1 mo 1 d');
});

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const r = routes[url];
    if (!r) throw new Error('unexpected ' + url);
    const headers = new Map(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { ok: (r.status || 200) < 400, status: r.status || 200, headers: { get: (k) => headers.get(k.toLowerCase()) ?? null }, json: async () => r.body };
  };
  fn.calls = calls;
  return fn;
}

const commit = (sha, author, committer = author) => ({ sha, html_url: `https://github.com/o/r/commit/${sha}`, commit: { message: 'first\nbody', author: { date: author }, committer: { date: committer } } });
const base = 'https://api.github.com/repos/o/r';

test('fetchAge walks to the last page', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2026-07-28T11:59:10Z', pushed_at: '2026-12-20T22:44:19Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('new', '2026-12-20T00:00:00Z')], headers: { Link: '<x?per_page=1&page=2>; rel="next", <x?per_page=1&sha=main&page=1763>; rel="last"' } },
    [`${base}/commits?per_page=1&sha=new&page=1763`]: { body: [commit('0d30e3e', '2026-07-28T12:10:12Z')] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f, token: 'T' });
  assert.equal(d.firstCommit.sha, '0d30e3e');
  assert.equal(d.firstCommit.message, 'first');
  assert.equal(d.commitCount, 1763);
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer T');
  const desc = RepoAge.describe(d, new Date('2026-12-21T00:00:00Z'));
  assert.equal(desc.text, '4 mo 22 d old');
  assert.match(desc.title, /Commits on main: 1,763/);
  assert.match(desc.title, /Oldest commit on main: 2026-07-28/);
  assert.equal(desc.imported, false);
});

test('fetchAge with a single commit and earlier author date flags imported history', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2026-07-28T00:00:00Z', default_branch: 'dev' } },
    [`${base}/commits?per_page=1&sha=dev`]: { body: [commit('abc', '2020-01-01T00:00:00Z', '2026-07-28T00:00:00Z')] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.firstCommit.date, '2020-01-01T00:00:00.000Z');
  assert.equal(d.commitCount, 1);
  assert.equal(f.calls[0].opts.headers.Authorization, undefined);
  assert.equal(RepoAge.describe(d).imported, true);
});

test('empty repository (409) is reported as no commits', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2026-07-28T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { status: 409, body: {} },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.empty, true);
  assert.equal(RepoAge.describe(d).text, 'no commits yet');
});

test('lookup caches results and rate-limit errors', async () => {
  const mem = new Map();
  const platform = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => '' };
  const limited = fakeFetch({ [base]: { status: 403, body: {}, headers: { 'x-ratelimit-remaining': '0' } } });
  const t0 = Date.now();
  await assert.rejects(RepoAge.lookup('o', 'r', platform, { fetchImpl: limited, now: t0 }), (e) => e.rateLimited && e.retryAt >= t0 + 59000);
  // second call inside the pause hits the cached error, no request
  await assert.rejects(RepoAge.lookup('o', 'R', platform, { fetchImpl: limited, now: t0 + 1000 }), (e) => e.cached && e.rateLimited);
  assert.equal(limited.calls.length, 1);
  // after the one-minute pause it retries and caches success
  const ok = fakeFetch({
    [base]: { body: { full_name: 'o/r', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('a', '2026-01-01T00:00:00Z')] },
  });
  const d = await RepoAge.lookup('o', 'r', platform, { fetchImpl: ok, now: t0 + 2 * 60 * 1000 });
  assert.equal(d.firstCommit.sha, 'a');
  await RepoAge.lookup('o', 'r', platform, { fetchImpl: ok, now: t0 + 3 * 60 * 1000 });
  assert.equal(ok.calls.length, 2);
});

test('plain 403 without exhausted limit is not treated as rate limit', async () => {
  const f = fakeFetch({ [base]: { status: 403, body: {}, headers: { 'x-ratelimit-remaining': '42' } } });
  await assert.rejects(RepoAge.fetchAge('o', 'r', { fetchImpl: f }), (e) => e.status === 403 && !e.rateLimited);
});

test('a 5xx response is retried once', async () => {
  let n = 0;
  const f = async () => {
    n += 1;
    const ok = n > 1;
    return { ok, status: ok ? 200 : 502, headers: { get: () => null }, json: async () => ({ full_name: 'o/r' }) };
  };
  let calls = 0;
  const g = async (url, opts) => {
    calls += 1;
    if (url.endsWith('/repos/o/r')) return f(url, opts);
    return { ok: false, status: 409, headers: { get: () => null }, json: async () => ({}) };
  };
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: g, retryDelays: [1, 1, 1] });
  assert.equal(n, 2);
  assert.equal(calls, 3);
  assert.equal(d.empty, true);
});

test('last page that keeps failing with 5xx falls back to the creation date', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2020-01-01T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('new', '2026-12-20T00:00:00Z')], headers: { Link: '<x?page=900000>; rel="last"' } },
    [`${base}/commits?per_page=1&sha=new&page=900000`]: { status: 500, body: {} },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f, retryDelays: [1, 1, 1] });
  assert.equal(f.calls.length, 2 + 4);
  assert.equal(d.incomplete, true);
  assert.equal(d.empty, false);
  const desc = RepoAge.describe(d, new Date('2026-12-21T00:00:00Z'));
  assert.equal(desc.text, '6 y 11 mo on GitHub');
  assert.match(desc.title, /900,000/);
});

test('next without last is treated as incomplete, not as a one-commit repo', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2020-01-01T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('new', '2026-12-20T00:00:00Z')], headers: { Link: '<x?page=2>; rel="next"' } },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.incomplete, true);
  assert.equal(d.firstCommit, null);
  assert.match(RepoAge.describe(d).text, /on GitHub$/);
});

test('last page is pinned to the head sha, and an empty last page is incomplete', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2020-01-01T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('abc123', '2026-12-20T00:00:00Z')], headers: { Link: '<x?page=5>; rel="last"' } },
    [`${base}/commits?per_page=1&sha=abc123&page=5`]: { body: [] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(f.calls[2].url, `${base}/commits?per_page=1&sha=abc123&page=5`);
  assert.equal(d.incomplete, true);
  assert.equal(d.empty, false);
});

test('branch with an empty commit list is empty', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [] },
  });
  assert.equal((await RepoAge.fetchAge('o', 'r', { fetchImpl: f })).empty, true);
});

function memPlatform(token = '') {
  const mem = new Map();
  return { mem, token: async () => token, get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); },
    keys: async () => [...mem.keys()], remove: async (ks) => ks.forEach((k) => mem.delete(k)) };
}
const okRoutes = () => fakeFetch({
  [base]: { body: { full_name: 'o/r', default_branch: 'main' } },
  [`${base}/commits?per_page=1&sha=main`]: { body: [commit('a', '2026-01-01T00:00:00Z')] },
});

test('cache entries are separate per token and never store the token itself', async () => {
  const p = memPlatform('');
  const f = okRoutes();
  await RepoAge.lookup('o', 'r', p, { fetchImpl: f, now: 0 });
  p.token = async () => 'secret-token';
  await RepoAge.lookup('o', 'r', p, { fetchImpl: f, now: 1 });
  assert.equal(f.calls.length, 4); // second token misses the cache
  assert.ok(f.calls[2].opts.headers.Authorization.endsWith('secret-token'));
  assert.ok(![...p.mem.keys()].some((k) => k.includes('secret')));
  assert.notEqual(RepoAge.tokenTag('a'), RepoAge.tokenTag('b'));
});

test('a rate limit pauses every repository until reset', async () => {
  const p = memPlatform();
  const resetSec = Math.floor(Date.now() / 1000) + 1800;
  const limited = fakeFetch({ [base]: { status: 403, body: {}, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetSec) } } });
  const now = Date.now();
  await assert.rejects(RepoAge.lookup('o', 'r', p, { fetchImpl: limited, now }), (e) => e.rateLimited && e.retryAt === resetSec * 1000);
  const other = fakeFetch({});
  await assert.rejects(RepoAge.lookup('x', 'y', p, { fetchImpl: other, now: now + 1000 }), (e) => e.cached && e.rateLimited);
  assert.equal(other.calls.length, 0);
  // after the reset, lookups resume
  const d = await RepoAge.lookup('o', 'r', p, { fetchImpl: okRoutes(), now: resetSec * 1000 + 1 });
  assert.equal(d.firstCommit.sha, 'a');
});

test('secondary rate limit (403 + Retry-After) counts as rate-limited', async () => {
  const f = fakeFetch({ [base]: { status: 403, body: {}, headers: { 'retry-after': '120', 'x-ratelimit-remaining': '4000' } } });
  const t = Date.now();
  await assert.rejects(RepoAge.fetchAge('o', 'r', { fetchImpl: f }), (e) => e.rateLimited && e.retryAt >= t + 119000);
});

test('empty results are cached for an hour, not a week', async () => {
  const p = memPlatform();
  const f = fakeFetch({ [base]: { body: { full_name: 'o/r', default_branch: 'main' } }, [`${base}/commits?per_page=1&sha=main`]: { status: 409, body: {} } });
  await RepoAge.lookup('o', 'r', p, { fetchImpl: f, now: 0 });
  const entry = [...p.mem.values()][0];
  assert.equal(entry.expires, 3600 * 1000);
});

test('cache write failures do not break the lookup', async () => {
  const p = memPlatform();
  p.set = async () => { throw new Error('quota'); };
  const d = await RepoAge.lookup('o', 'r', p, { fetchImpl: okRoutes(), now: 0 });
  assert.equal(d.firstCommit.sha, 'a');
});

test('prune removes expired entries once a day and keeps the token', async () => {
  const p = memPlatform();
  p.mem.set('token', 'x');
  p.mem.set('repo-age:token', 'y');
  p.mem.set(`${RepoAge.CACHE_PREFIX}anon:a/b`, { expires: 50 });
  p.mem.set(`${RepoAge.CACHE_PREFIX}anon:c/d`, { expires: 500 });
  p.mem.set('repo-age:ratelimit:anon', { expires: 10 });
  p.mem.set('repo-age:v2:anon:old/format', { expires: 9e15 }); // a still-valid entry in the old format
  p.mem.set('repo-age:pruned', 1);
  assert.equal(await RepoAge.prune(p, 100), 4);
  assert.deepEqual([...p.mem.keys()].sort(), ['repo-age:pruned:v3', 'repo-age:token', `${RepoAge.CACHE_PREFIX}anon:c/d`, 'token'].sort());
  p.mem.set(`${RepoAge.CACHE_PREFIX}anon:e/f`, { expires: 1 });
  assert.equal(await RepoAge.prune(p, 200), 0); // already pruned today
});

test('secondary rate limit 403 without Retry-After is detected from the message', async () => {
  const f = async () => ({ ok: false, status: 403, headers: { get: () => null }, json: async () => ({ message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }) });
  await assert.rejects(RepoAge.fetchAge('o', 'r', { fetchImpl: f }), (e) => e.rateLimited === true);
});

test('a 409 on the last page is incomplete, not empty', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2020-01-01T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('h', '2026-12-20T00:00:00Z')], headers: { Link: '<x?page=9>; rel="last"' } },
    [`${base}/commits?per_page=1&sha=h&page=9`]: { status: 409, body: {} },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.incomplete, true);
  assert.equal(d.empty, false);
});

test('a commit without usable dates is incomplete instead of throwing', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: '2020-01-01T00:00:00Z', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [{ sha: 'x', commit: { message: 'm', author: {}, committer: { date: 'garbage' } } }] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.firstCommit, null);
  assert.equal(d.incomplete, true);
  assert.match(RepoAge.describe(d).text, /on GitHub$/);
});

test('invalid creation and push dates are dropped instead of throwing', async () => {
  const f = fakeFetch({
    [base]: { body: { full_name: 'o/r', created_at: 'not a date', pushed_at: '', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('a', '2026-01-01T00:00:00Z')] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f });
  assert.equal(d.createdAt, null);
  assert.equal(d.pushedAt, null);
  assert.doesNotThrow(() => RepoAge.describe(d));
});

test('commitRate gives a factual pace', () => {
  const now = new Date('2026-12-21T00:00:00Z');
  assert.equal(RepoAge.commitRate(1763, '2026-07-28T12:10:12Z', now), '12 commits/day');
  assert.equal(RepoAge.commitRate(30, '2026-12-01T00:00:00Z', now), '1.5 commits/day');
  assert.equal(RepoAge.commitRate(10, '2025-12-21T00:00:00Z', now), '0.2 commits/week');
  assert.equal(RepoAge.commitRate(1, '2020-01-01T00:00:00Z', now), null);
  assert.equal(RepoAge.commitRate(50, '2026-12-20T12:00:00Z', now), null); // under a day
});

test('the tooltip shows the pace', async () => {
  const d = { fullName: 'o/r', createdAt: '2026-07-28T11:59:10Z', defaultBranch: 'main', commitCount: 1763,
    firstCommit: { sha: '0d30e3e', date: '2026-07-28T12:10:12Z', message: 'm', url: 'u' } };
  assert.match(RepoAge.describe(d, new Date('2026-12-21T00:00:00Z')).title, /Average pace since the oldest commit: 12 commits\/day/);
});

test('pace is measured up to the lookup time, not the viewing time', () => {
  const d = { fullName: 'o/r', defaultBranch: 'main', commitCount: 200, fetchedAt: '2026-01-21T00:00:00Z',
    firstCommit: { sha: 'abc1234', date: '2026-01-01T00:00:00Z', message: 'm', url: 'u' } };
  const t = RepoAge.describe(d, new Date('2026-01-21T20:00:00Z')).title;
  assert.match(t, /Average pace since the oldest commit: 10 commits\/day/);
  assert.match(t, /Checked 20 h ago\./);
});

test('incomplete without a creation date says unavailable, not "no commits"', () => {
  assert.equal(RepoAge.describe({ fullName: 'o/r', incomplete: true, createdAt: null }).text, 'age unavailable');
});

test('secondary limit without Retry-After does not use the primary reset time', async () => {
  const reset = String(Math.floor(Date.now() / 1000) + 5);
  const f = async () => ({ ok: false, status: 403, headers: { get: (k) => ({ 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': reset })[k.toLowerCase()] ?? null },
    json: async () => ({ message: 'You have exceeded a secondary rate limit.' }) });
  const t0 = Date.now();
  await assert.rejects(RepoAge.fetchAge('o', 'r', { fetchImpl: f }), (e) => e.rateLimited && e.retryAt >= t0 + 60000 && e.retryAt < t0 + 70000);
  // the pause starts when the slow response arrives, not when the lookup began
  const mem = new Map();
  const p = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => '' };
  const slow = async (...a) => { await new Promise((r) => setTimeout(r, 300)); return f(...a); };
  const before = Date.now();
  await assert.rejects(RepoAge.lookup('o', 'r', p, { fetchImpl: slow, now: before }), (e) => e.rateLimited);
  assert.ok([...mem.values()][0].expires >= before + 300 + 60000 - 5);
});

test('a token removed mid-lookup is not used again and nothing is cached under it', async () => {
  const mem = new Map();
  let token = 'secret';
  const seen = [];
  const p = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => token };
  const f = async (url, opts) => {
    seen.push(opts.headers.Authorization || 'none');
    if (url.endsWith('/repos/o/r')) { token = ''; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ full_name: 'o/r', default_branch: 'main' }) }; }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => [commit('a', '2026-01-01T00:00:00Z')] };
  };
  const d = await RepoAge.lookup('o', 'r', p, { fetchImpl: f, now: 0 });
  assert.equal(d.firstCommit.sha, 'a');
  assert.deepEqual(seen, ['Bearer secret', 'none', 'none']); // the second request went out without the removed token
  assert.ok([...mem.keys()].every((k) => !k.includes(RepoAge.tokenTag('secret'))));
});

test('an error is not cached when the token changed while the request ran', async () => {
  const mem = new Map();
  let token = 'secret';
  const p = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => token };
  const f = async () => { token = ''; return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) }; };
  await assert.rejects(RepoAge.lookup('o', 'r', p, { fetchImpl: f, now: 0 }));
  assert.ok([...mem.keys()].every((k) => !k.includes(RepoAge.tokenTag('secret'))));
});

test('two rate limits at once: the longer pause survives', async () => {
  const mem = new Map();
  const p = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => '' };
  const t0 = Date.now();
  const limited = (seconds) => async () => ({ ok: false, status: 403, headers: { get: (k) => ({ 'retry-after': String(seconds), 'x-ratelimit-remaining': '10' })[k.toLowerCase()] ?? null }, json: async () => ({ message: 'secondary rate limit' }) });
  await Promise.allSettled([
    RepoAge.lookup('o', 'a', p, { fetchImpl: limited(900), now: t0 }),
    RepoAge.lookup('o', 'b', p, { fetchImpl: limited(60), now: t0 }),
  ]);
  const pause = mem.get('repo-age:ratelimit:anon');
  assert.ok(pause.expires >= t0 + 899000, `pause ${pause.expires - t0} ms`);
});

test('with key listing, pause entries are immutable: a late shorter pause never hides a longer one', async () => {
  const p = memPlatform();
  const t0 = Date.now();
  const limited = (seconds, delay) => async () => {
    await new Promise((r) => setTimeout(r, delay));
    return { ok: false, status: 403, headers: { get: (k) => ({ 'retry-after': String(seconds), 'x-ratelimit-remaining': '10' })[k.toLowerCase()] ?? null }, json: async () => ({ message: 'secondary rate limit' }) };
  };
  await Promise.allSettled([
    RepoAge.lookup('o', 'a', p, { fetchImpl: limited(900, 0), now: t0 }),
    RepoAge.lookup('o', 'b', p, { fetchImpl: limited(60, 50), now: t0 }), // arrives later, shorter
  ]);
  const pauses = [...p.mem.entries()].filter(([k]) => k.startsWith('repo-age:ratelimit:anon:')).map(([, v]) => v.expires);
  assert.ok(Math.max(...pauses) >= t0 + 899000);
  // a new lookup sees the longest pause
  await assert.rejects(RepoAge.lookup('o', 'c', p, { fetchImpl: async () => { throw new Error('must not fetch'); }, now: t0 + 120000 }), (e) => e.rateLimited);
  // pruning removes only expired pause entries
  await RepoAge.prune(p, t0 + 10 * 60000);
  assert.equal([...p.mem.keys()].filter((k) => k.startsWith('repo-age:ratelimit:anon:')).length, 1);
});
