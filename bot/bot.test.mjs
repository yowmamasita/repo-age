import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractRepos, formatComment, skipReason, runOnce, reconcile, makeStore, selftest } from './bot.mjs';

const NOW = Date.parse('2026-12-21T04:00:00Z');
const cfg = { enabled: true, subreddits: ['rust', 'selfhosted'], dailyCap: 2, perSubredditDailyCap: 1, minGapMinutes: 20, maxGapMinutes: 60, maxPostAgeHours: 6, maxReposPerComment: 3 };
const post = (id, extra = {}) => ({ id, subreddit: 'rust', is_self: true, author: 'alice', created_utc: NOW / 1000 - 600, selftext: `see https://github.com/octocat/Hello-World`, ...extra });
const data = { fullName: 'octocat/Hello-World', createdAt: '2011-01-26T19:01:12Z', firstCommit: { date: '2011-01-26T19:06:43Z', sha: 'x', message: 'm' } };
const tmpStore = () => makeStore(fs.mkdtempSync(path.join(os.tmpdir(), 'rab-')));
const deps = (over = {}) => {
  const d = { botName: 'repoagebot', alerts: [], sent: [], newPosts: async () => [post('p1')], alreadyCommented: async () => false,
    lookup: async () => data, ownComments: async () => [], now: () => NOW, random: () => 0,
    comment: async (id, text) => { d.sent.push({ id, text }); return { json: { errors: [], data: { things: [{ data: { id: 'c1', permalink: `/r/rust/comments/${id}/x/c1/` } }] } } }; },
    notify: async (t) => { d.alerts.push(t); return true; }, ...over };
  return d;
};

test('extractRepos finds repos in markdown, skips reserved paths and duplicates', () => {
  const t = 'Check [this](https://github.com/Kheopsian/Hydranos) and github.com/foo/bar.git, again https://www.github.com/kheopsian/hydranos/tree/main and https://github.com/topics/rust and https://github.com/sponsors/x and https://github.com/a/b.';
  assert.deepEqual(extractRepos(t), [{ owner: 'Kheopsian', repo: 'Hydranos' }, { owner: 'foo', repo: 'bar' }, { owner: 'a', repo: 'b' }]);
  assert.equal(extractRepos('https://github.com/a/1 https://github.com/a/2 https://github.com/a/3 https://github.com/a/4').length, 3);
  assert.deepEqual(extractRepos('no links here'), []);
});

test('formatComment renders a table with age and imported marker', () => {
  const t = formatComment([{ owner: 'octocat', repo: 'Hello-World', data }, { owner: 'o', repo: 'r', data: { fullName: 'o/r', createdAt: '2026-01-01T00:00:00Z', firstCommit: { date: '2020-01-01T00:00:00Z' } } },
    { owner: 'big', repo: 'x', data: { fullName: 'big/x', createdAt: '2020-01-01T00:00:00Z', incomplete: true } }], new Date(NOW));
  assert.match(t, /\| \[octocat\/Hello-World\]\(https:\/\/github.com\/octocat\/Hello-World\) \| 2011-01-26 \| 15 y 10 mo \| 2011-01-26 \|/);
  assert.match(t, /\(history is older\)/);
  assert.match(t, /not available \| 6 y 11 mo on GitHub/);
  assert.match(t, /I am a bot/);
});

test('skipReason', () => {
  assert.equal(skipReason(post('a'), cfg, 'repoagebot', NOW), null);
  assert.equal(skipReason(post('a', { is_self: false }), cfg, 'b', NOW), 'not a self post');
  assert.equal(skipReason(post('a', { author: 'RepoAgeBot' }), cfg, 'repoagebot', NOW), 'own post');
  assert.equal(skipReason(post('a', { created_utc: NOW / 1000 - 7 * 3600 }), cfg, 'b', NOW), 'too old');
  assert.equal(skipReason(post('a', { subreddit: 'other' }), cfg, 'b', NOW), 'subreddit not allowed');
  assert.equal(skipReason(post('a', { locked: true }), cfg, 'b', NOW), 'locked, archived or removed');
});

test('a successful run books first, sends once, reports to Ben, and sets the gap', async () => {
  const store = tmpStore(); const d = deps();
  let bookedBeforeSend = false;
  d.comment = async (id, text) => { bookedBeforeSend = store.load().attempts[0]?.status === 'booked'; d.sent.push({ id, text }); return { json: { errors: [], data: { things: [{ data: { id: 'c1', permalink: '/r/rust/comments/p1/x/c1/' } }] } } }; };
  const r = await runOnce(cfg, store, d);
  assert.match(r, /^sent https:\/\/www.reddit.com\/r\/rust/);
  assert.ok(bookedBeforeSend);
  assert.equal(d.sent.length, 1);
  assert.match(d.alerts[0], /commented on r\/rust/);
  const s = store.load();
  assert.equal(s.attempts[0].status, 'sent');
  assert.equal(s.nextAllowedAt, NOW + 20 * 60000);
  // the gap blocks the next run
  assert.match(await runOnce(cfg, store, d), /^waiting until/);
});

test('caps: daily, per subreddit, and the same post never twice', async () => {
  const store = tmpStore();
  let t = NOW;
  const d = deps({ now: () => t, newPosts: async () => [post('p1'), post('p2'), post('p3', { subreddit: 'selfhosted' }), post('p4', { subreddit: 'selfhosted' })] });
  assert.match(await runOnce(cfg, store, d), /^sent/);
  t += 3600000; assert.match(await runOnce(cfg, store, d), /^sent/); // rust is at its per-sub cap, so p3 (selfhosted) next
  t += 3600000; assert.equal(await runOnce(cfg, store, d), 'daily cap reached');
  assert.deepEqual(d.sent.map((x) => x.id), ['p1', 'p3']);
});

test('duplicate check right before sending skips posts the bot already answered', async () => {
  const store = tmpStore(); const d = deps({ alreadyCommented: async () => true });
  assert.equal(await runOnce(cfg, store, d), 'nothing to answer');
  assert.equal(d.sent.length, 0);
});

test('disabled, paused, halted and dry-run send nothing', async () => {
  const store = tmpStore(); const d = deps();
  assert.equal(await runOnce({ ...cfg, enabled: false }, store, d), 'disabled in config.json');
  fs.writeFileSync(path.join(store.dir, 'PAUSE'), '');
  assert.equal(await runOnce(cfg, store, d), 'paused (PAUSE file)');
  fs.rmSync(path.join(store.dir, 'PAUSE'));
  const dry = await runOnce({ ...cfg, enabled: false }, store, d, { dryRun: true });
  assert.match(dry, /^DRY RUN would reply to https:\/\/redd.it\/p1/);
  assert.equal(d.sent.length, 0);
  const s = store.load(); s.halted = { reason: 'x' }; store.save(s);
  assert.equal(await runOnce(cfg, store, d), 'halted: x');
  assert.equal(d.sent.length, 0);
});

test('Reddit refusing the comment backs off 6 h and does not retry that post', async () => {
  const store = tmpStore(); const d = deps({ comment: async () => ({ json: { errors: [['RATELIMIT', 'you are doing that too much', 'ratelimit']] } }) });
  assert.match(await runOnce(cfg, store, d), /^rejected: RATELIMIT/);
  const s = store.load();
  assert.equal(s.attempts[0].status, 'rejected');
  assert.equal(s.nextAllowedAt, NOW + 6 * 3600000);
  assert.ok(s.seen.p1);
  assert.match(d.alerts[0], /refused/);
});

test('an answer without a comment id halts like an unknown send', async () => {
  const store = tmpStore(); const d = deps({ comment: async () => ({ json: { errors: [], data: {} } }) });
  assert.equal(await runOnce(cfg, store, d), 'halted after an unclear answer');
  assert.ok(store.load().halted);
});

test('posts whose repos all fail to resolve are skipped, not answered', async () => {
  const store = tmpStore(); const d = deps({ lookup: async () => { throw new Error('404'); } });
  assert.equal(await runOnce(cfg, store, d), 'nothing to answer');
  assert.equal(d.sent.length, 0);
});

test('three failed reads in a row alert Ben', async () => {
  const store = tmpStore(); const d = deps({ newPosts: async () => { throw new Error('503'); } });
  for (let i = 0; i < 3; i++) await runOnce(cfg, store, d);
  assert.equal(d.alerts.length, 1);
});

test('reconcile resolves an unknown attempt that did go out, and halts on unlogged comments', async () => {
  const store = tmpStore();
  store.save({ seen: {}, attempts: [{ postId: 'p1', subreddit: 'rust', at: NOW, status: 'unknown' }], halted: { reason: 'x' }, nextAllowedAt: 0 });
  let d = deps({ ownComments: async () => [{ id: 'c1', link_id: 't3_p1' }] });
  assert.match(await reconcile(cfg, store, d), /^ok/);
  assert.equal(store.load().attempts[0].status, 'sent');
  d = deps({ ownComments: async () => [{ id: 'c1', link_id: 't3_p1' }, { id: 'c9', link_id: 't3_zzz' }] });
  assert.match(await reconcile(cfg, store, d), /not in the log/);
  assert.match(d.alerts[0], /HALTED/);
});

test('selftest passes', async () => {
  assert.match(await selftest(), /^selftest ok/);
});
