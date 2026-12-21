#!/usr/bin/env node
// Repo Age Reddit bot: replies with the age of GitHub repositories linked in the body of new self posts.
//
// Rules it enforces in code (Ben's rules for automation that acts on its own):
//  1. Off until every outward path has run for real once: `enabled` in config.json stays false until then.
//  2. Book before acting: the attempt, the daily count and the next allowed time are saved before the comment is sent.
//  3. Unknown means stop: any error after a send went out halts the bot and messages Ben; it is never retried.
//  4. Limits here, not in a prompt: daily cap, per-subreddit cap, random gap, subreddit allowlist, PAUSE file,
//     a duplicate check right before sending, --dry-run.
//  5. Loud: every comment, halt or repeated error is sent to Ben as a Discord DM.
//  6. `reconcile` compares the log with the bot account's own comment list and halts on a mismatch.
//  7. `selftest` simulates a send lost after the press and asserts the booking, the halt and the alert.
//
// Usage: node bot/bot.mjs run [--dry-run] | reconcile | selftest | status | resume
// Secrets come from the environment (see README.md): REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET, REDDIT_USERNAME,
// REDDIT_PASSWORD, optional GITHUB_TOKEN, DISCORD_BOT_TOKEN (or ~/.hermes/.env) and DISCORD_USER_ID.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const RepoAge = require('../src/core.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;

export function loadConfig(file = path.join(HERE, 'config.json')) {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    enabled: false, subreddits: [], dailyCap: 5, perSubredditDailyCap: 2, minGapMinutes: 20, maxGapMinutes: 60,
    maxPostAgeHours: 6, maxReposPerComment: 3, stateDir: path.join(os.homedir(), '.local/state/repo-age-bot'), ...c,
  };
}

// ---------- pure helpers ----------

const RESERVED_OWNERS = new Set(['about', 'apps', 'blog', 'collections', 'contact', 'enterprise', 'events', 'explore',
  'features', 'issues', 'login', 'marketplace', 'new', 'notifications', 'orgs', 'organizations', 'pricing', 'pulls',
  'search', 'security', 'settings', 'site', 'sponsors', 'topics', 'trending', 'users', 'join', 'codespaces', 'copilot']);

/** GitHub repositories linked in a post body, in order of appearance, without duplicates. */
export function extractRepos(text, max = 3) {
  const out = [];
  const seen = new Set();
  const re = /(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})/g;
  for (const m of String(text || '').matchAll(re)) {
    const owner = m[1];
    const repo = m[2].replace(/\.git$/i, '').replace(/[.]+$/, '');
    if (!repo || RESERVED_OWNERS.has(owner.toLowerCase())) continue;
    const key = `${owner}/${repo}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ owner, repo });
    if (out.length >= max) break;
  }
  return out;
}

const ymd = (d) => new Date(d).toISOString().slice(0, 10);

/** The comment text for a list of {owner, repo, data} rows (data from RepoAge.lookup). */
export function formatComment(rows, now = new Date()) {
  const lines = ['Repo age, from the oldest commit on the default branch:', '',
    '| Repository | Oldest commit | Age | On GitHub since |', '|---|---|---|---|'];
  for (const { owner, repo, data } of rows) {
    const name = `[${data.fullName || `${owner}/${repo}`}](https://github.com/${data.fullName || `${owner}/${repo}`})`;
    const since = data.createdAt ? ymd(data.createdAt) : 'unknown';
    if (data.firstCommit) {
      const imported = data.createdAt && new Date(data.createdAt) - new Date(data.firstCommit.date) > 30 * DAY;
      lines.push(`| ${name} | ${ymd(data.firstCommit.date)} | ${RepoAge.formatAge(data.firstCommit.date, now)} | ${since}${imported ? ' (history is older)' : ''} |`);
    } else if (data.incomplete) {
      lines.push(`| ${name} | not available | ${data.createdAt ? `${RepoAge.formatAge(data.createdAt, now)} on GitHub` : 'unknown'} | ${since} |`);
    } else {
      lines.push(`| ${name} | no commits yet | – | ${since} |`);
    }
  }
  lines.push('', '^(I am a bot. Commit dates are set by the committer and can be backdated.) ^[Source](https://github.com/yowmamasita/repo-age)');
  return lines.join('\n');
}

/** Why a post must be skipped, or null. */
export function skipReason(post, cfg, botName, now = Date.now()) {
  if (!post.is_self) return 'not a self post';
  if (post.locked || post.archived || post.removed_by_category) return 'locked, archived or removed';
  if (post.author && botName && post.author.toLowerCase() === botName.toLowerCase()) return 'own post';
  if (now - post.created_utc * 1000 > cfg.maxPostAgeHours * 3600000) return 'too old';
  if (!cfg.subreddits.map((s) => s.toLowerCase()).includes(String(post.subreddit).toLowerCase())) return 'subreddit not allowed';
  return null;
}

// ---------- state (atomic, fsynced) ----------

export function makeStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'state.json');
  return {
    dir,
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { seen: {}, attempts: [], halted: null, nextAllowedAt: 0, errors: 0 }; }
    },
    save(state) {
      const tmp = `${file}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      fs.writeSync(fd, JSON.stringify(state, null, 1));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fs.renameSync(tmp, file);
    },
    paused: () => fs.existsSync(path.join(dir, 'PAUSE')),
  };
}

const sentToday = (state, now, sub) => state.attempts.filter((a) => now - a.at < DAY && a.status !== 'rejected' && (!sub || a.subreddit.toLowerCase() === sub.toLowerCase())).length;

// ---------- outside world (replaceable in tests) ----------

export function realDeps(cfg) {
  const ua = `repo-age-bot/1.0 (by u/${process.env.REDDIT_USERNAME || 'unknown'}; https://github.com/yowmamasita/repo-age)`;
  let token = null;
  async function reddit(method, url, form) {
    if (!token) {
      const basic = Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString('base64');
      const r = await fetch('https://www.reddit.com/api/v1/access_token', { method: 'POST',
        headers: { Authorization: `Basic ${basic}`, 'User-Agent': ua, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'password', username: process.env.REDDIT_USERNAME, password: process.env.REDDIT_PASSWORD }) });
      const j = await r.json();
      if (!j.access_token) throw new Error(`reddit auth failed: ${r.status} ${j.error || ''}`);
      token = j.access_token;
    }
    const r = await fetch(`https://oauth.reddit.com${url}`, { method,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': ua, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form) : undefined });
    if (!r.ok) { const e = new Error(`reddit ${method} ${url.split('?')[0]}: ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  }
  const mem = new Map();
  const platform = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => process.env.GITHUB_TOKEN || '' };
  return {
    botName: process.env.REDDIT_USERNAME,
    newPosts: async () => (await reddit('GET', `/r/${cfg.subreddits.join('+')}/new?limit=50&raw_json=1`)).data.children.map((c) => c.data),
    alreadyCommented: async (postId, botName) => {
      const [, comments] = await reddit('GET', `/comments/${postId}?limit=500&depth=1&raw_json=1`);
      return comments.data.children.some((c) => c.data && String(c.data.author).toLowerCase() === botName.toLowerCase());
    },
    lookup: (owner, repo) => RepoAge.lookup(owner, repo, platform),
    comment: (postId, text) => reddit('POST', '/api/comment', { api_type: 'json', thing_id: `t3_${postId}`, text }),
    ownComments: async (botName) => (await reddit('GET', `/user/${botName}/comments?limit=100&raw_json=1`)).data.children.map((c) => c.data),
    notify: (text) => discordDm(text),
    now: () => Date.now(),
    random: Math.random,
  };
}

async function discordDm(text) {
  let token = process.env.DISCORD_BOT_TOKEN;
  if (!token) {
    try {
      const line = fs.readFileSync(path.join(os.homedir(), '.hermes/.env'), 'utf8').split('\n').find((l) => l.startsWith('DISCORD_BOT_TOKEN='));
      token = line && line.slice('DISCORD_BOT_TOKEN='.length).trim();
    } catch { /* no env file */ }
  }
  const user = process.env.DISCORD_USER_ID || '136543011268984833';
  if (!token) { console.error('ALERT (no Discord token):', text); return false; }
  const h = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (repo-age-bot, 1)' };
  const ch = await (await fetch('https://discord.com/api/v10/users/@me/channels', { method: 'POST', headers: h, body: JSON.stringify({ recipient_id: user }) })).json();
  const r = await fetch(`https://discord.com/api/v10/channels/${ch.id}/messages`, { method: 'POST', headers: h,
    body: JSON.stringify({ content: `[repo-age-bot] ${text}`.slice(0, 1900), allowed_mentions: { parse: [] }, flags: 4 }) });
  return r.ok;
}

// ---------- commands ----------

async function halt(store, state, deps, reason) {
  state.halted = { reason, at: deps.now() };
  store.save(state);
  await deps.notify(`HALTED: ${reason}. Nothing will be posted until \`node bot/bot.mjs resume\`.`).catch(() => {});
}

/** One pass: find at most one post to answer, book it, send the comment. Returns a short status string. */
export async function runOnce(cfg, store, deps, { dryRun = false } = {}) {
  const state = store.load();
  const now = deps.now();
  if (!dryRun && !cfg.enabled) return 'disabled in config.json';
  if (state.halted) return `halted: ${state.halted.reason}`;
  if (store.paused()) return 'paused (PAUSE file)';
  if (!cfg.subreddits.length) return 'no subreddits allowed';
  if (!dryRun && now < (state.nextAllowedAt || 0)) return `waiting until ${new Date(state.nextAllowedAt).toISOString()}`;
  if (!dryRun && sentToday(state, now) >= cfg.dailyCap) return 'daily cap reached';

  let posts;
  try {
    posts = await deps.newPosts();
    state.errors = 0;
  } catch (e) {
    state.errors = (state.errors || 0) + 1;
    store.save(state);
    if (state.errors >= 3) await deps.notify(`${state.errors} failed reads in a row: ${e.message}`).catch(() => {});
    return `read failed: ${e.message}`;
  }

  for (const post of posts.sort((a, b) => a.created_utc - b.created_utc)) {
    if (state.seen[post.id]) continue;
    const skip = skipReason(post, cfg, deps.botName, now);
    const repos = skip ? [] : extractRepos(post.selftext, cfg.maxReposPerComment);
    if (skip || !repos.length) { state.seen[post.id] = now; continue; }
    if (!dryRun && sentToday(state, now, post.subreddit) >= cfg.perSubredditDailyCap) continue; // try again tomorrow

    const rows = [];
    for (const r of repos) {
      try { rows.push({ ...r, data: await deps.lookup(r.owner, r.repo) }); } catch { /* private, deleted or rate-limited: leave it out */ }
    }
    if (!rows.length) { state.seen[post.id] = now; continue; }
    const text = formatComment(rows, new Date(now));
    if (dryRun) {
      store.save(state);
      return `DRY RUN would reply to https://redd.it/${post.id} (r/${post.subreddit}):\n${text}`;
    }

    // Duplicate check right before sending. Reading posts nothing, so a failure here is a clean skip.
    try {
      if (await deps.alreadyCommented(post.id, deps.botName)) { state.seen[post.id] = now; continue; }
    } catch (e) {
      store.save(state);
      return `duplicate check failed, nothing sent: ${e.message}`;
    }

    // Book before acting.
    const gap = (cfg.minGapMinutes + deps.random() * (cfg.maxGapMinutes - cfg.minGapMinutes)) * 60000;
    const attempt = { postId: post.id, subreddit: post.subreddit, at: now, status: 'booked', repos: rows.map((r) => `${r.owner}/${r.repo}`) };
    state.attempts.push(attempt);
    state.seen[post.id] = now;
    state.nextAllowedAt = now + gap;
    store.save(state);

    let res;
    try {
      res = await deps.comment(post.id, text);
    } catch (e) {
      attempt.status = 'unknown';
      attempt.error = e.message;
      await halt(store, state, deps, `comment on https://redd.it/${post.id} may or may not have gone out (${e.message}); check it, then run reconcile`);
      return 'halted after an unknown send';
    }
    const errors = res?.json?.errors || [];
    const thing = res?.json?.data?.things?.[0]?.data;
    if (errors.length) {
      // Reddit answered with an error, so nothing was posted. Do not retry this post; back off and tell Ben.
      attempt.status = 'rejected';
      attempt.error = errors.map((x) => x.join(' ')).join('; ');
      state.nextAllowedAt = now + 6 * 3600000;
      store.save(state);
      await deps.notify(`Reddit refused the comment on https://redd.it/${post.id}: ${attempt.error}. Backing off 6 h.`).catch(() => {});
      return `rejected: ${attempt.error}`;
    }
    if (!thing?.id) {
      attempt.status = 'unknown';
      await halt(store, state, deps, `comment on https://redd.it/${post.id} returned no id; check it, then run reconcile`);
      return 'halted after an unclear answer';
    }
    attempt.status = 'sent';
    attempt.commentId = thing.id;
    attempt.permalink = thing.permalink ? `https://www.reddit.com${thing.permalink}` : `https://redd.it/${post.id}`;
    store.save(state);
    await deps.notify(`commented on r/${post.subreddit}: ${attempt.permalink} (${attempt.repos.join(', ')})`).catch(() => {});
    return `sent ${attempt.permalink}`;
  }
  store.save(state);
  return 'nothing to answer';
}

/** Compares the log with the bot account's own comments; halts and tells Ben on any mismatch. */
export async function reconcile(cfg, store, deps) {
  const state = store.load();
  const mine = await deps.ownComments(deps.botName);
  const onReddit = new Map(mine.map((c) => [String(c.link_id).replace(/^t3_/, ''), c]));
  const problems = [];
  for (const a of state.attempts) {
    const c = onReddit.get(a.postId);
    if (a.status === 'unknown') {
      if (c) { a.status = 'sent'; a.commentId = c.id; a.reconciled = true; } else problems.push(`unknown attempt on ${a.postId} is not on the account`);
    } else if (a.status === 'sent' && !c && deps.now() - a.at < 7 * DAY && mine.length < 100) {
      problems.push(`logged comment on ${a.postId} is missing (removed?)`);
    }
  }
  const logged = new Set(state.attempts.map((a) => a.postId));
  for (const [postId] of onReddit) if (!logged.has(postId)) problems.push(`comment on ${postId} is not in the log`);
  store.save(state);
  if (problems.length) await halt(store, state, deps, `reconcile found ${problems.length} mismatch(es): ${problems.join('; ')}`);
  return problems.length ? `mismatch: ${problems.join('; ')}` : `ok: ${mine.length} comments on the account, ${state.attempts.length} in the log`;
}

/** Simulates a send that is lost after the press, and asserts it is booked, halted and reported. */
export async function selftest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-age-bot-'));
  const store = makeStore(dir);
  const alerts = [];
  const now = Date.now();
  const cfg = { ...loadConfig(), enabled: true, subreddits: ['test'], stateDir: dir };
  const deps = {
    botName: 'repoagebot',
    newPosts: async () => [{ id: 'abc', subreddit: 'test', is_self: true, author: 'someone', created_utc: now / 1000 - 60,
      selftext: 'look https://github.com/octocat/Hello-World' }],
    alreadyCommented: async () => false,
    lookup: async () => ({ fullName: 'octocat/Hello-World', createdAt: '2011-01-26T19:01:12Z',
      firstCommit: { date: '2011-01-26T19:06:43Z', sha: 'x', message: 'first' } }),
    comment: async () => { throw new Error('socket hang up after request was written'); },
    ownComments: async () => [],
    notify: async (t) => { alerts.push(t); return true; },
    now: () => now,
    random: () => 0.5,
  };
  const r1 = await runOnce(cfg, store, deps);
  const s = store.load();
  const checks = {
    'run reports a halt': r1 === 'halted after an unknown send',
    'attempt was booked': s.attempts.length === 1 && s.attempts[0].postId === 'abc',
    'attempt is marked unknown': s.attempts[0].status === 'unknown',
    'bot is halted': !!s.halted,
    'Ben was told': alerts.some((a) => a.startsWith('HALTED')),
    'next run sends nothing': (await runOnce(cfg, store, { ...deps, comment: async () => { throw new Error('must not be called'); } })).startsWith('halted'),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
  return failed.length ? `SELFTEST FAILED: ${failed.join(', ')}` : `selftest ok (${Object.keys(checks).length} checks)`;
}

async function main(argv) {
  const cmd = argv[0] || 'status';
  if (cmd === 'selftest') { const r = await selftest(); console.log(r); return r.startsWith('selftest ok') ? 0 : 1; }
  const cfg = loadConfig();
  const store = makeStore(cfg.stateDir);
  if (cmd === 'status') { const s = store.load(); console.log(JSON.stringify({ enabled: cfg.enabled, subreddits: cfg.subreddits, halted: s.halted, paused: store.paused(),
    nextAllowedAt: s.nextAllowedAt && new Date(s.nextAllowedAt).toISOString(), last24h: sentToday(s, Date.now()), attempts: s.attempts.slice(-5) }, null, 1)); return 0; }
  if (cmd === 'resume') { const s = store.load(); s.halted = null; store.save(s); console.log('resumed'); return 0; }
  const deps = realDeps(cfg);
  if (cmd === 'run') { const r = await runOnce(cfg, store, deps, { dryRun: argv.includes('--dry-run') }); console.log(r); return r.startsWith('halted') ? 3 : 0; }
  if (cmd === 'reconcile') { const r = await reconcile(cfg, store, deps); console.log(r); return r.startsWith('ok') ? 0 : 3; }
  console.error('usage: bot.mjs run [--dry-run] | reconcile | selftest | status | resume');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
