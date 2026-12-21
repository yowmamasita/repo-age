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
    [`${base}/commits?per_page=1&sha=main&page=1763`]: { body: [commit('0d30e3e', '2026-07-28T12:10:12Z')] },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f, token: 'T' });
  assert.equal(d.firstCommit.sha, '0d30e3e');
  assert.equal(d.firstCommit.message, 'first');
  assert.equal(d.commitCount, 1763);
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer T');
  const desc = RepoAge.describe(d, new Date('2026-12-21T00:00:00Z'));
  assert.equal(desc.text, '4 mo 22 d old');
  assert.match(desc.title, /Commits on main: 1,763/);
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
  await assert.rejects(RepoAge.lookup('o', 'r', platform, { fetchImpl: limited, now: 1000 }), (e) => e.rateLimited);
  // second call inside 10 minutes hits the cached error, no request
  await assert.rejects(RepoAge.lookup('o', 'R', platform, { fetchImpl: limited, now: 2000 }), (e) => e.cached && e.rateLimited);
  assert.equal(limited.calls.length, 1);
  // after expiry it retries and caches success
  const ok = fakeFetch({
    [base]: { body: { full_name: 'o/r', default_branch: 'main' } },
    [`${base}/commits?per_page=1&sha=main`]: { body: [commit('a', '2026-01-01T00:00:00Z')] },
  });
  const d = await RepoAge.lookup('o', 'r', platform, { fetchImpl: ok, now: 1000 + 11 * 60 * 1000 });
  assert.equal(d.firstCommit.sha, 'a');
  await RepoAge.lookup('o', 'r', platform, { fetchImpl: ok, now: 1000 + 12 * 60 * 1000 });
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
    [`${base}/commits?per_page=1&sha=main&page=900000`]: { status: 500, body: {} },
  });
  const d = await RepoAge.fetchAge('o', 'r', { fetchImpl: f, retryDelays: [1, 1, 1] });
  assert.equal(f.calls.length, 2 + 4);
  assert.equal(d.timedOut, true);
  assert.equal(d.empty, false);
  const desc = RepoAge.describe(d, new Date('2026-12-21T00:00:00Z'));
  assert.equal(desc.text, '6 y 11 mo on GitHub');
  assert.match(desc.title, /900,000/);
});
