import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractRepos, formatComment, skipReason, runOnce, reconcile, makeStore, emptyState, selftest, validateConfig, resume, resolveAttempt } from './bot.mjs';

const NOW = Date.parse('2026-12-21T04:00:00Z');
const cfg = { enabled: true, subreddits: ['rust', 'selfhosted'], dailyCap: 2, perSubredditDailyCap: 1, minGapMinutes: 20, maxGapMinutes: 60, maxPostAgeHours: 6, maxReposPerComment: 3 };
const post = (id, extra = {}) => ({ id, subreddit: 'rust', is_self: true, author: 'alice', created_utc: NOW / 1000 - 600, selftext: 'see https://github.com/octocat/Hello-World', ...extra });
const data = { fullName: 'octocat/Hello-World', createdAt: '2011-01-26T19:01:12Z', firstCommit: { date: '2011-01-26T19:06:43Z', sha: 'x', message: 'm' } };
const tmpStore = () => { const s = makeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'rab-'))); s.save(emptyState()); return s; };
const okAnswer = (id) => ({ json: { errors: [], data: { things: [{ data: { id: `c_${id}`, permalink: `/r/x/comments/${id}/x/c_${id}/` } }] } } });
const deps = (over = {}) => {
  const d = { botName: 'repoagebot', alerts: [], sent: [], alertsConfigured: () => true,
    newPosts: async () => ({ posts: [post('p1')] }), ownComments: async () => [], lookup: async () => data, now: () => NOW, random: () => 0,
    comment: async (id, text) => { d.sent.push({ id, text }); return okAnswer(id); },
    notify: async (t) => { d.alerts.push(t); return true; }, ...over };
  return d;
};

test('extractRepos: exact github.com host only, skips reserved paths and duplicates', () => {
  const t = 'Check [this](https://github.com/Kheopsian/Hydranos) and github.com/foo/bar.git, again https://www.github.com/kheopsian/hydranos/tree/main and https://github.com/topics/rust and https://github.com/sponsors/x and https://github.com/a/b.';
  assert.deepEqual(extractRepos(t), [{ owner: 'Kheopsian', repo: 'Hydranos' }, { owner: 'foo', repo: 'bar' }, { owner: 'a', repo: 'b' }]);
  assert.deepEqual(extractRepos('https://notgithub.com/a/b https://gist.github.com/a/b x.github.com/a/b user@github.com/a/b'), []);
  assert.equal(extractRepos('https://github.com/a/1 https://github.com/a/2 https://github.com/a/3 https://github.com/a/4').length, 3);
});

test('formatComment renders a table, escapes names, plain disclosure, no link footer', () => {
  const t = formatComment([{ owner: 'octocat', repo: 'Hello-World', data }, { owner: 'o', repo: 'my_repo', data: { fullName: 'o/my_repo', createdAt: '2026-01-01T00:00:00Z', firstCommit: { date: '2020-01-01T00:00:00Z' } } },
    { owner: 'big', repo: 'x', data: { fullName: 'big/x', createdAt: '2020-01-01T00:00:00Z', incomplete: true } }], new Date(NOW));
  assert.match(t, /\| \[octocat\/Hello-World\]\(https:\/\/github.com\/octocat\/Hello-World\) \| 2011-01-26 \| 15 y 10 mo \| 2011-01-26 \|/);
  assert.match(t, /\[o\/my\\_repo\]\(https:\/\/github.com\/o\/my_repo\)/);
  assert.match(t, /\(history is older\)/);
  assert.match(t, /not available \| 6 y 11 mo on GitHub/);
  assert.match(t, /I am a bot\./);
  assert.doesNotMatch(t, /\^/);
});

test('skipReason', () => {
  assert.equal(skipReason(post('a'), cfg, 'repoagebot', NOW), null);
  assert.equal(skipReason(post('a', { is_self: false }), cfg, 'b', NOW), 'not a self post');
  assert.equal(skipReason(post('a', { author: 'RepoAgeBot' }), cfg, 'repoagebot', NOW), 'own post');
  assert.equal(skipReason(post('a', { created_utc: NOW / 1000 - 7 * 3600 }), cfg, 'b', NOW), 'too old');
  assert.equal(skipReason(post('a', { subreddit: 'other' }), cfg, 'b', NOW), 'subreddit not allowed');
  assert.equal(skipReason(post('a', { locked: true }), cfg, 'b', NOW), 'locked, archived or removed');
});

test('config validation fails closed', () => {
  assert.doesNotThrow(() => validateConfig({ ...cfg }));
  assert.throws(() => validateConfig({ ...cfg, enabled: 'false' }), /enabled/);
  assert.throws(() => validateConfig({ ...cfg, dailyCap: 1000 }), /dailyCap/);
  assert.throws(() => validateConfig({ ...cfg, dailyCap: '5' }), /dailyCap/);
  assert.throws(() => validateConfig({ ...cfg, minGapMinutes: 90, maxGapMinutes: 60 }), /minGap/);
  assert.throws(() => validateConfig({ ...cfg, subreddits: ['r/rust'] }), /subreddits/);
  assert.throws(() => validateConfig({ ...cfg, dryrun: true }), /unknown setting/);
});

test('missing or corrupt state stops the bot instead of starting fresh', async () => {
  const store = makeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'rab-')));
  await assert.rejects(runOnce(cfg, store, deps()), /run `bot.mjs init`/);
  fs.writeFileSync(path.join(store.dir, 'state.json'), '{"oops":');
  await assert.rejects(runOnce(cfg, store, deps()), /JSON/);
  fs.writeFileSync(path.join(store.dir, 'state.json'), '{"version":1}');
  await assert.rejects(runOnce(cfg, store, deps()), /invalid/);
});

test('a successful run books first, sends once, reports to Ben, and sets the gap', async () => {
  const store = tmpStore(); const d = deps();
  let bookedBeforeSend = false;
  d.comment = async (id) => { bookedBeforeSend = store.load().attempts[0]?.status === 'booked'; d.sent.push({ id }); return okAnswer(id); };
  const r = await runOnce(cfg, store, d);
  assert.match(r, /^sent https:\/\/www.reddit.com\//);
  assert.ok(bookedBeforeSend);
  assert.equal(d.sent.length, 1);
  assert.match(d.alerts[0], /commented on r\/rust/);
  const s = store.load();
  assert.equal(s.attempts[0].status, 'sent');
  assert.equal(s.nextAllowedAt, NOW + 20 * 60000);
  assert.match(await runOnce(cfg, store, d), /^waiting until/);
});

test('caps: daily, per subreddit, and the same post never twice', async () => {
  const store = tmpStore();
  let t = NOW;
  const d = deps({ now: () => t, newPosts: async () => ({ posts: [post('p1'), post('p2'), post('p3', { subreddit: 'selfhosted' }), post('p4', { subreddit: 'selfhosted' })] }) });
  assert.match(await runOnce(cfg, store, d), /^sent/);
  t += 3600000; assert.match(await runOnce(cfg, store, d), /^sent/);
  t += 3600000; assert.equal(await runOnce(cfg, store, d), 'daily cap reached');
  assert.deepEqual(d.sent.map((x) => x.id), ['p1', 'p3']);
});

test('two runs at once: the second cannot take the lock, so only one comment goes out', async () => {
  const store = tmpStore();
  let release;
  const gate = new Promise((r) => { release = r; });
  const d = deps({ comment: async (id) => { await gate; d.sent.push({ id }); return okAnswer(id); } });
  const first = runOnce({ ...cfg, dailyCap: 5, perSubredditDailyCap: 5 }, store, d);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await runOnce({ ...cfg, dailyCap: 5, perSubredditDailyCap: 5 }, store, d), 'another run holds the lock');
  await assert.rejects(reconcile(cfg, store, d).then((r) => { if (r === 'another run holds the lock') throw new Error(r); return r; }), /lock/);
  release();
  assert.match(await first, /^sent/);
  assert.equal(d.sent.length, 1);
});

test('a booking left by a crashed run halts the next run', async () => {
  const store = tmpStore();
  const s = store.load(); s.attempts.push({ postId: 'p1', subreddit: 'rust', at: NOW, status: 'booked' }); store.save(s);
  const d = deps();
  assert.equal(await runOnce(cfg, store, d), 'halted: dangling booking');
  assert.equal(store.load().attempts[0].status, 'unknown');
  assert.equal(d.sent.length, 0);
  assert.match(d.alerts[0], /HALTED/);
  assert.throws(() => resume(store), /settle these first/);
  resolveAttempt(store, 'p1', 'not-sent');
  assert.equal(resume(store), 'resumed');
});

test('PAUSE set while lookups run is honoured before booking', async () => {
  const store = tmpStore();
  const d = deps({ lookup: async () => { fs.writeFileSync(path.join(store.dir, 'PAUSE'), ''); return data; } });
  assert.equal(await runOnce(cfg, store, d), 'paused (PAUSE file)');
  assert.equal(d.sent.length, 0);
  assert.equal(store.load().attempts.length, 0);
});

test('booking uses a fresh clock after slow lookups', async () => {
  const store = tmpStore();
  let t = NOW;
  const d = deps({ now: () => t, lookup: async () => { t += 10 * 60000; return data; } }); // a 10-minute lookup
  assert.match(await runOnce(cfg, store, d), /^sent/);
  const a = store.load().attempts[0];
  assert.equal(a.at, NOW + 10 * 60000);
  assert.equal(store.load().nextAllowedAt, NOW + 10 * 60000 + 20 * 60000);
});

test('duplicate check against the account\'s own comments skips posts already answered', async () => {
  const store = tmpStore(); const d = deps({ ownComments: async () => [{ id: 'c9', link_id: 't3_p1', parent_id: 't3_p1', created_utc: NOW / 1000 }] });
  assert.equal(await runOnce(cfg, store, d), 'nothing to answer');
  assert.equal(d.sent.length, 0);
});

test('disabled, paused, halted, no alert channel and dry-run send nothing', async () => {
  const store = tmpStore(); const d = deps();
  assert.equal(await runOnce({ ...cfg, enabled: false }, store, d), 'disabled in config.json');
  fs.writeFileSync(path.join(store.dir, 'PAUSE'), '');
  assert.equal(await runOnce(cfg, store, d), 'paused (PAUSE file)');
  fs.rmSync(path.join(store.dir, 'PAUSE'));
  assert.equal(await runOnce(cfg, store, deps({ alertsConfigured: () => false })), 'no alert channel (Discord token); refusing to post');
  const dry = await runOnce({ ...cfg, enabled: false }, store, d, { dryRun: true });
  assert.match(dry, /^DRY RUN would reply to https:\/\/redd.it\/p1/);
  assert.equal(d.sent.length, 0);
  const s = store.load(); s.halted = { reason: 'x' }; store.save(s);
  assert.equal(await runOnce(cfg, store, d), 'halted: x');
  assert.equal(d.sent.length, 0);
});

test('a Reddit error answer halts and keeps the booking (never auto-resumes)', async () => {
  const store = tmpStore(); const d = deps({ comment: async () => ({ json: { errors: [['RATELIMIT', 'you are doing that too much', 'ratelimit']] } }) });
  assert.equal(await runOnce(cfg, store, d), 'halted after an unclear answer');
  const s = store.load();
  assert.equal(s.attempts[0].status, 'unknown');
  assert.match(s.attempts[0].error, /RATELIMIT/);
  assert.ok(s.halted);
});

test('a malformed answer halts instead of crashing', async () => {
  for (const answer of [null, {}, { json: { errors: 'x' } }, { json: { errors: [], data: {} } }]) {
    const store = tmpStore();
    assert.equal(await runOnce(cfg, store, deps({ comment: async () => answer })), 'halted after an unclear answer');
  }
});

test('an undeliverable success alert halts the bot', async () => {
  const store = tmpStore(); const d = deps({ notify: async () => false });
  assert.equal(await runOnce(cfg, store, d), 'halted: alert not delivered');
  assert.ok(store.load().halted);
  assert.equal(store.load().attempts[0].status, 'sent');
});

test('transient lookup failures retry later; 404s give up', async () => {
  const store = tmpStore();
  const e503 = Object.assign(new Error('503'), { status: 503 });
  assert.equal(await runOnce(cfg, store, deps({ lookup: async () => { throw e503; } })), 'nothing to answer');
  assert.equal(store.load().seen.p1, undefined);
  const e404 = Object.assign(new Error('404'), { status: 404 });
  assert.equal(await runOnce(cfg, store, deps({ lookup: async () => { throw e404; } })), 'nothing to answer');
  assert.ok(store.load().seen.p1);
});

test('three failed reads in a row alert Ben', async () => {
  const store = tmpStore(); const d = deps({ newPosts: async () => { throw new Error('503'); } });
  for (let i = 0; i < 3; i++) await runOnce(cfg, store, d);
  assert.equal(d.alerts.length, 1);
});

test('reconcile: settles an unknown attempt that went out; halts on duplicates and unlogged comments', async () => {
  let store = tmpStore();
  let s = store.load(); s.attempts.push({ postId: 'p1', subreddit: 'rust', at: NOW, status: 'unknown' }); s.halted = { reason: 'x' }; store.save(s);
  assert.match(await reconcile(cfg, store, deps({ ownComments: async () => [{ id: 'c1', link_id: 't3_p1', parent_id: 't3_p1' }] })), /^ok/);
  assert.equal(store.load().attempts[0].status, 'sent');

  store = tmpStore();
  s = store.load(); s.attempts.push({ postId: 'p1', subreddit: 'rust', at: NOW, status: 'sent', commentId: 'c1' }); store.save(s);
  let d = deps({ ownComments: async () => [{ id: 'c1', link_id: 't3_p1', parent_id: 't3_p1' }, { id: 'c2', link_id: 't3_p1', parent_id: 't3_p1' }] });
  const r = await reconcile(cfg, store, d);
  assert.match(r, /2 comments on p1/);
  assert.match(r, /comment c2 on p1 is not in the log/);
  assert.match(d.alerts[0], /HALTED/);

  store = tmpStore();
  s = store.load(); s.attempts.push({ postId: 'p1', subreddit: 'rust', at: NOW, status: 'sent', commentId: 'c1' }); store.save(s);
  d = deps({ ownComments: async () => [] });
  assert.match(await reconcile(cfg, store, d), /logged comment c1 on p1 is missing/);
});

test('selftest passes', async () => {
  assert.match(await selftest(), /^selftest ok/);
});
