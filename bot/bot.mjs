#!/usr/bin/env node
// Repo Age Reddit bot: replies with the age of GitHub repositories linked in the body of new self posts.
//
// Rules it enforces in code (Ben's rules for automation that acts on its own):
//  1. Off until every outward path has run for real once: `enabled` must be exactly true in config.json.
//  2. Book before acting: the attempt, the daily count and the next allowed time are saved (fsynced) before sending.
//  3. Unknown means stop: any error or unclear answer after a send halts the bot and messages Ben; nothing is
//     retried. A booking left over from a crash is treated the same way. Halts are cleared only by `resolve`/`resume`
//     once every uncertain attempt has been settled.
//  4. Limits here, not in a prompt: daily and per-subreddit caps, random gap, subreddit allowlist, PAUSE file, a
//     duplicate check against the account's own comments right before sending, --dry-run, one comment per run,
//     an exclusive lock so two runs never overlap.
//  5. Loud: every comment and every halt is DMed to Ben; a run refuses to start without a working alert channel,
//     and an alert that cannot be delivered halts the bot (exit code 3 for systemd's OnFailure).
//  6. `reconcile` compares the log with the account's own comments (paginated, by comment id) and halts on a mismatch.
//  7. `selftest` simulates a send lost after the press and asserts the booking, the halt and the alert.
//
// Usage: node bot/bot.mjs init | run [--dry-run] | reconcile | status | resolve <postId> sent|not-sent | resume | selftest
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const RepoAge = require('../src/core.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;
const VERSION = '1.0.0';
const RECONCILE_WINDOW = 7 * DAY;

// ---------- config (strict: anything odd fails closed) ----------

const LIMITS = { dailyCap: [1, 20], perSubredditDailyCap: [1, 10], minGapMinutes: [5, 1440], maxGapMinutes: [5, 1440],
  maxPostAgeHours: [1, 48], maxReposPerComment: [1, 5] };

export function validateConfig(c) {
  const errors = [];
  if (typeof c.enabled !== 'boolean') errors.push('enabled must be true or false');
  if (!Array.isArray(c.subreddits) || !c.subreddits.every((s) => typeof s === 'string' && /^[A-Za-z0-9_]{2,21}$/.test(s))) errors.push('subreddits must be a list of subreddit names');
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (!Number.isInteger(c[k]) || c[k] < lo || c[k] > hi) errors.push(`${k} must be an integer from ${lo} to ${hi}`);
  }
  if (c.minGapMinutes > c.maxGapMinutes) errors.push('minGapMinutes must not exceed maxGapMinutes');
  const known = new Set(['enabled', 'subreddits', 'stateDir', ...Object.keys(LIMITS)]);
  for (const k of Object.keys(c)) if (!known.has(k)) errors.push(`unknown setting ${k}`);
  if (errors.length) throw new Error(`config.json: ${errors.join('; ')}`);
  return c;
}

export function loadConfig(file = path.join(HERE, 'config.json')) {
  const c = validateConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
  return { ...c, stateDir: c.stateDir || path.join(os.homedir(), '.local/state/repo-age-bot') };
}

// ---------- pure helpers ----------

const RESERVED_OWNERS = new Set(['about', 'apps', 'blog', 'collections', 'contact', 'enterprise', 'events', 'explore',
  'features', 'issues', 'login', 'marketplace', 'new', 'notifications', 'orgs', 'organizations', 'pricing', 'pulls',
  'search', 'security', 'settings', 'site', 'sponsors', 'topics', 'trending', 'users', 'join', 'codespaces', 'copilot']);

/** GitHub repositories linked in a post body (exact host github.com or www.github.com), in order, without duplicates. */
export function extractRepos(text, max = 3) {
  const out = [];
  const seen = new Set();
  const re = /(?<![\w.@-])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})/g;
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
const esc = (s) => String(s).replace(/([\\`*_{}[\]()#+!|<>~^])/g, '\\$1');

/** The comment text for a list of {owner, repo, data} rows (data from RepoAge.lookup). */
export function formatComment(rows, now = new Date()) {
  const lines = ['Repository age, from the oldest commit on the default branch:', '',
    '| Repository | Oldest commit | Age | On GitHub since |', '|---|---|---|---|'];
  for (const { owner, repo, data } of rows) {
    const full = data.fullName || `${owner}/${repo}`;
    const name = `[${esc(full)}](https://github.com/${full})`;
    const since = data.createdAt ? ymd(data.createdAt) : 'unknown';
    if (data.firstCommit) {
      const imported = data.createdAt && new Date(data.createdAt) - new Date(data.firstCommit.date) > 30 * DAY;
      lines.push(`| ${name} | ${ymd(data.firstCommit.date)} | ${RepoAge.formatAge(data.firstCommit.date, now)} | ${since}${imported ? ' (history is older)' : ''} |`);
    } else if (data.incomplete) {
      lines.push(`| ${name} | not available | ${data.createdAt ? `${RepoAge.formatAge(data.createdAt, now)} on GitHub` : 'unknown'} | ${since} |`);
    } else {
      lines.push(`| ${name} | no commits yet | - | ${since} |`);
    }
  }
  lines.push('', 'I am a bot. Commit dates are set by whoever made the commit and can be backdated.');
  return lines.join('\n');
}

/** Why a post must be skipped, or null. */
export function skipReason(post, cfg, botName, now = Date.now()) {
  if (!post || typeof post.id !== 'string') return 'malformed';
  if (!post.is_self) return 'not a self post';
  if (post.locked || post.archived || post.removed_by_category) return 'locked, archived or removed';
  if (post.author && botName && post.author.toLowerCase() === botName.toLowerCase()) return 'own post';
  if (!(post.created_utc > 0) || now - post.created_utc * 1000 > cfg.maxPostAgeHours * 3600000) return 'too old';
  if (!cfg.subreddits.map((s) => s.toLowerCase()).includes(String(post.subreddit).toLowerCase())) return 'subreddit not allowed';
  return null;
}

// ---------- state: explicit init, validated, durable atomic writes, exclusive lock ----------

export function emptyState() {
  return { version: 1, seen: {}, attempts: [], halted: null, nextAllowedAt: 0, errors: 0, redditBackoffUntil: 0 };
}

function validState(s) {
  return s && s.version === 1 && typeof s.seen === 'object' && Array.isArray(s.attempts) && typeof s.nextAllowedAt === 'number'
    && s.attempts.every((a) => typeof a.postId === 'string' && ['booked', 'sent', 'unknown', 'rejected', 'not-sent'].includes(a.status));
}

export function makeStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'state.json');
  const lockFile = path.join(dir, 'lock');
  return {
    dir,
    exists: () => fs.existsSync(file),
    load() {
      // No silent fresh state: a missing or broken file stops the bot.
      if (!fs.existsSync(file)) throw new Error(`no state at ${file}; run \`bot.mjs init\` once`);
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!validState(s)) throw new Error(`state at ${file} is invalid; fix or restore it by hand`);
      return s;
    },
    save(state) {
      const tmp = `${file}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try { fs.writeFileSync(fd, JSON.stringify(state, null, 1)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
      const dfd = fs.openSync(dir, 'r');
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    },
    paused: () => fs.existsSync(path.join(dir, 'PAUSE')),
    /** Exclusive lock across processes; a lock left by a dead process is taken over. */
    lock() {
      for (let i = 0; i < 2; i++) {
        try {
          const fd = fs.openSync(lockFile, 'wx', 0o600);
          fs.writeSync(fd, String(process.pid));
          fs.closeSync(fd);
          return () => { try { fs.unlinkSync(lockFile); } catch { /* already gone */ } };
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          const pid = Number(fs.readFileSync(lockFile, 'utf8')) || 0;
          let alive = false;
          try { process.kill(pid, 0); alive = pid > 0; } catch (err) { alive = err.code === 'EPERM'; }
          if (alive) return null;
          fs.unlinkSync(lockFile); // stale
        }
      }
      return null;
    },
  };
}

const countToday = (state, now, sub) => state.attempts.filter((a) => now - a.at < DAY && a.status !== 'not-sent'
  && (!sub || String(a.subreddit).toLowerCase() === sub.toLowerCase())).length;

function prune(state, now) {
  for (const [id, t] of Object.entries(state.seen)) if (now - t > 7 * DAY) delete state.seen[id];
  state.attempts = state.attempts.filter((a) => now - a.at < 30 * DAY || a.status === 'unknown' || a.status === 'booked');
}

// ---------- outside world (replaceable in tests) ----------

export function realDeps() {
  const user = process.env.REDDIT_USERNAME;
  const ua = `linux:cc.sarmiento.repoage:v${VERSION} (by /u/${user})`;
  let token = null;
  const timeout = () => AbortSignal.timeout(20000);
  async function reddit(method, url, form) {
    if (!token) {
      const basic = Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString('base64');
      const r = await fetch('https://www.reddit.com/api/v1/access_token', { method: 'POST', signal: timeout(),
        headers: { Authorization: `Basic ${basic}`, 'User-Agent': ua, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'password', username: user, password: process.env.REDDIT_PASSWORD }) });
      const j = await r.json().catch(() => ({}));
      if (!j.access_token) throw new Error(`reddit auth failed: ${r.status} ${j.error || ''}`);
      token = j.access_token;
    }
    const r = await fetch(`https://oauth.reddit.com${url}`, { method, signal: timeout(),
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': ua, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form) : undefined });
    const remaining = Number(r.headers.get('x-ratelimit-remaining'));
    const reset = Number(r.headers.get('x-ratelimit-reset'));
    if (!r.ok) { const e = new Error(`reddit ${method} ${url.split('?')[0]}: ${r.status}`); e.status = r.status; throw e; }
    const body = await r.json();
    return { body, backoffUntil: Number.isFinite(remaining) && remaining < 5 && reset > 0 ? Date.now() + reset * 1000 : 0 };
  }
  const mem = new Map();
  const platform = { get: async (k) => mem.get(k), set: async (k, v) => { mem.set(k, v); }, token: async () => process.env.GITHUB_TOKEN || '' };
  return {
    botName: user,
    alertsConfigured: () => !!discordToken(),
    newPosts: async (subs) => {
      const r = await reddit('GET', `/r/${subs.join('+')}/new?limit=50&raw_json=1`);
      return { posts: r.body.data.children.map((c) => c.data), backoffUntil: r.backoffUntil };
    },
    /** The account's own comments newer than `since`, all pages. */
    ownComments: async (since) => {
      const out = [];
      let after = '';
      for (let page = 0; page < 20; page++) {
        const r = await reddit('GET', `/user/${user}/comments?limit=100&sort=new&raw_json=1${after ? `&after=${after}` : ''}`);
        const items = r.body.data.children.map((c) => c.data);
        out.push(...items);
        after = r.body.data.after;
        if (!after || !items.length || items[items.length - 1].created_utc * 1000 < since) break;
      }
      return out.filter((c) => c.created_utc * 1000 >= since);
    },
    lookup: (owner, repo) => RepoAge.lookup(owner, repo, platform),
    comment: async (postId, text) => (await reddit('POST', '/api/comment', { api_type: 'json', thing_id: `t3_${postId}`, text })).body,
    notify: (text) => discordDm(text),
    now: () => Date.now(),
    random: Math.random,
  };
}

function discordToken() {
  if (process.env.DISCORD_BOT_TOKEN) return process.env.DISCORD_BOT_TOKEN;
  try {
    const line = fs.readFileSync(path.join(os.homedir(), '.hermes/.env'), 'utf8').split('\n').find((l) => l.startsWith('DISCORD_BOT_TOKEN='));
    return line ? line.slice('DISCORD_BOT_TOKEN='.length).trim() : '';
  } catch { return ''; }
}

/** DMs Ben; resolves true only when Discord confirmed the message. */
async function discordDm(text) {
  const token = discordToken();
  if (!token) return false;
  const user = process.env.DISCORD_USER_ID || '136543011268984833';
  const h = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (repo-age-bot, 1)' };
  try {
    const cr = await fetch('https://discord.com/api/v10/users/@me/channels', { method: 'POST', headers: h, body: JSON.stringify({ recipient_id: user }), signal: AbortSignal.timeout(15000) });
    if (!cr.ok) return false;
    const ch = await cr.json();
    const r = await fetch(`https://discord.com/api/v10/channels/${ch.id}/messages`, { method: 'POST', headers: h, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ content: `[repo-age-bot] ${text}`.slice(0, 1900), allowed_mentions: { parse: [] }, flags: 4 }) });
    return r.ok;
  } catch { return false; }
}

// ---------- commands ----------

async function alert(deps, text) {
  let ok = false;
  try { ok = await deps.notify(text); } catch { ok = false; }
  if (!ok) console.error(`ALERT NOT DELIVERED: ${text}`);
  return ok;
}

async function halt(store, state, deps, reason) {
  state.halted = { reason, at: deps.now() };
  store.save(state);
  await alert(deps, `HALTED: ${reason}. Nothing will be posted until it is settled (bot.mjs status / resolve / resume).`);
}

/** Checks that must all pass at the start of a run and again right before booking. */
function blocked(cfg, store, state, now, dryRun) {
  if (state.halted) return `halted: ${state.halted.reason}`;
  if (store.paused()) return 'paused (PAUSE file)';
  if (!cfg.subreddits.length) return 'no subreddits allowed';
  if (dryRun) return null;
  if (cfg.enabled !== true) return 'disabled in config.json';
  if (now < (state.nextAllowedAt || 0)) return `waiting until ${new Date(state.nextAllowedAt).toISOString()}`;
  if (now < (state.redditBackoffUntil || 0)) return `Reddit rate limit, waiting until ${new Date(state.redditBackoffUntil).toISOString()}`;
  if (countToday(state, now) >= cfg.dailyCap) return 'daily cap reached';
  return null;
}

/** One pass: find at most one post to answer, book it, send the comment. Returns a short status string. */
export async function runOnce(cfg, store, deps, { dryRun = false } = {}) {
  const release = store.lock();
  if (!release) return 'another run holds the lock';
  try {
    return await runLocked(cfg, store, deps, dryRun);
  } finally {
    release();
  }
}

async function runLocked(cfg, store, deps, dryRun) {
  const state = store.load();
  // A booking without an outcome means an earlier run died around the send: treat it as unknown.
  const dangling = state.attempts.filter((a) => a.status === 'booked');
  if (dangling.length) {
    for (const a of dangling) a.status = 'unknown';
    await halt(store, state, deps, `found ${dangling.length} booking(s) without an outcome (${dangling.map((a) => a.postId).join(', ')}); a run probably died after sending`);
    return 'halted: dangling booking';
  }
  const first = blocked(cfg, store, state, deps.now(), dryRun);
  if (first) return first;
  if (!dryRun && !deps.alertsConfigured()) return 'no alert channel (Discord token); refusing to post';

  let posts;
  try {
    const r = await deps.newPosts(cfg.subreddits);
    posts = r.posts;
    if (r.backoffUntil) state.redditBackoffUntil = r.backoffUntil;
    state.errors = 0;
  } catch (e) {
    state.errors = (state.errors || 0) + 1;
    store.save(state);
    if (state.errors >= 3) await alert(deps, `${state.errors} failed Reddit reads in a row: ${e.message}`);
    return `read failed: ${e.message}`;
  }
  prune(state, deps.now());

  for (const post of posts.filter((p) => p && typeof p.id === 'string').sort((a, b) => a.created_utc - b.created_utc)) {
    if (state.seen[post.id] || state.attempts.some((a) => a.postId === post.id)) continue;
    const skip = skipReason(post, cfg, deps.botName, deps.now());
    const repos = skip ? [] : extractRepos(post.selftext, cfg.maxReposPerComment);
    if (skip || !repos.length) { state.seen[post.id] = deps.now(); continue; }
    if (!dryRun && countToday(state, deps.now(), post.subreddit) >= cfg.perSubredditDailyCap) continue; // maybe tomorrow

    const rows = [];
    let transient = false;
    for (const r of repos) {
      try { rows.push({ ...r, data: await deps.lookup(r.owner, r.repo) }); } catch (e) { if (e.status !== 404) transient = true; }
    }
    if (!rows.length) {
      if (!transient) state.seen[post.id] = deps.now(); // only give up on a post when its repos really don't exist
      continue;
    }
    const text = formatComment(rows, new Date(deps.now()));
    if (dryRun) {
      store.save(state);
      return `DRY RUN would reply to https://redd.it/${post.id} (r/${post.subreddit}):\n${text}`;
    }

    // Duplicate check right before sending, against the account's own comments (complete, unlike a thread listing).
    let mine;
    try {
      mine = await deps.ownComments(deps.now() - RECONCILE_WINDOW);
    } catch (e) {
      state.errors = (state.errors || 0) + 1;
      store.save(state);
      if (state.errors >= 3) await alert(deps, `${state.errors} failed duplicate checks in a row: ${e.message}`);
      return `duplicate check failed, nothing sent: ${e.message}`;
    }
    if (mine.some((c) => String(c.link_id) === `t3_${post.id}`)) { state.seen[post.id] = deps.now(); continue; }

    // Re-check everything with a fresh clock: lookups and the duplicate check take time.
    const now = deps.now();
    const late = blocked(cfg, store, state, now, false) || (countToday(state, now, post.subreddit) >= cfg.perSubredditDailyCap ? 'per-subreddit cap reached' : null);
    if (late) { store.save(state); return late; }

    // Book before acting.
    const attempt = { postId: post.id, subreddit: post.subreddit, at: now, status: 'booked', repos: rows.map((r) => `${r.owner}/${r.repo}`) };
    state.attempts.push(attempt);
    state.seen[post.id] = now;
    state.nextAllowedAt = now + (cfg.minGapMinutes + deps.random() * (cfg.maxGapMinutes - cfg.minGapMinutes)) * 60000;
    store.save(state);

    let res;
    try {
      res = await deps.comment(post.id, text);
    } catch (e) {
      attempt.status = 'unknown';
      attempt.error = e.message;
      await halt(store, state, deps, `comment on https://redd.it/${post.id} may or may not have gone out (${e.message})`);
      return 'halted after an unknown send';
    }
    let thing = null;
    let errors = null;
    try {
      errors = res.json.errors;
      thing = res.json.data?.things?.[0]?.data ?? null;
    } catch { errors = null; }
    if (!Array.isArray(errors) || errors.length || !thing?.id) {
      // Anything but a clean answer with a comment id: keep the booking, halt, let Ben look.
      attempt.status = 'unknown';
      attempt.error = Array.isArray(errors) && errors.length ? errors.map((x) => [].concat(x).join(' ')).join('; ') : 'answer had no comment id';
      await halt(store, state, deps, `comment on https://redd.it/${post.id} got an unclear answer (${attempt.error})`);
      return 'halted after an unclear answer';
    }
    attempt.status = 'sent';
    attempt.commentId = thing.id;
    attempt.permalink = thing.permalink ? `https://www.reddit.com${thing.permalink}` : `https://redd.it/${post.id}`;
    store.save(state);
    if (!await alert(deps, `commented on r/${post.subreddit}: ${attempt.permalink} (${attempt.repos.join(', ')})`)) {
      state.halted = { reason: 'could not deliver the success alert', at: deps.now() };
      store.save(state);
      return 'halted: alert not delivered';
    }
    return `sent ${attempt.permalink}`;
  }
  store.save(state);
  return 'nothing to answer';
}

/** Compares the log with the account's own comments (by comment id); halts and tells Ben on any mismatch. */
export async function reconcile(cfg, store, deps) {
  const release = store.lock();
  if (!release) return 'another run holds the lock';
  try {
    const state = store.load();
    const since = deps.now() - RECONCILE_WINDOW;
    const mine = await deps.ownComments(since);
    const byPost = new Map();
    for (const c of mine) {
      const post = String(c.link_id).replace(/^t3_/, '');
      byPost.set(post, [...(byPost.get(post) || []), c]);
    }
    const problems = [];
    for (const [post, list] of byPost) {
      if (list.length > 1) problems.push(`${list.length} comments on ${post}`);
      if (list.some((c) => c.parent_id && c.parent_id !== c.link_id)) problems.push(`a reply below the top level on ${post}`);
    }
    for (const a of state.attempts) {
      const list = byPost.get(a.postId) || [];
      if (a.status === 'unknown' || a.status === 'booked') {
        if (list.length === 1) { a.status = 'sent'; a.commentId = list[0].id; a.reconciled = deps.now(); }
        else if (!list.length && a.at >= since) problems.push(`uncertain attempt on ${a.postId} is not on the account: resolve it by hand`);
      } else if (a.status === 'sent' && a.at >= since) {
        if (!list.some((c) => c.id === a.commentId)) problems.push(`logged comment ${a.commentId} on ${a.postId} is missing (removed?)`);
      } else if (a.status === 'not-sent' && list.length) {
        problems.push(`attempt on ${a.postId} was settled as not sent but a comment exists`);
      }
    }
    const logged = new Set(state.attempts.filter((a) => a.status === 'sent').map((a) => a.commentId));
    for (const c of mine) if (!logged.has(c.id)) problems.push(`comment ${c.id} on ${String(c.link_id).replace(/^t3_/, '')} is not in the log`);
    store.save(state);
    if (problems.length) {
      await halt(store, state, deps, `reconcile found ${problems.length} mismatch(es): ${problems.join('; ')}`);
      return `mismatch: ${problems.join('; ')}`;
    }
    return `ok: ${mine.length} comments in the last 7 days, all logged`;
  } finally {
    release();
  }
}

/** Settles an uncertain attempt by hand after looking at the post. */
export function resolveAttempt(store, postId, outcome) {
  if (!['sent', 'not-sent'].includes(outcome)) throw new Error('outcome must be sent or not-sent');
  const release = store.lock();
  if (!release) throw new Error('another run holds the lock');
  try {
    const state = store.load();
    const a = state.attempts.find((x) => x.postId === postId && (x.status === 'unknown' || x.status === 'booked'));
    if (!a) throw new Error(`no uncertain attempt on ${postId}`);
    a.status = outcome;
    a.resolvedByHand = true;
    store.save(state);
    return `${postId} settled as ${outcome}`;
  } finally {
    release();
  }
}

export function resume(store) {
  const release = store.lock();
  if (!release) throw new Error('another run holds the lock');
  try {
    const state = store.load();
    const open = state.attempts.filter((a) => a.status === 'unknown' || a.status === 'booked');
    if (open.length) throw new Error(`settle these first (reconcile, or resolve <postId> sent|not-sent): ${open.map((a) => a.postId).join(', ')}`);
    state.halted = null;
    state.errors = 0;
    store.save(state);
    return 'resumed';
  } finally {
    release();
  }
}

/** Simulates a send that is lost after the press, and asserts it is booked, halted and reported. */
export async function selftest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-age-bot-'));
  const store = makeStore(dir);
  store.save(emptyState());
  const alerts = [];
  const now = Date.now();
  const cfg = { enabled: true, subreddits: ['test'], dailyCap: 5, perSubredditDailyCap: 2, minGapMinutes: 20, maxGapMinutes: 60, maxPostAgeHours: 6, maxReposPerComment: 3, stateDir: dir };
  let bookedAtSend = null;
  const deps = {
    botName: 'repoagebot',
    alertsConfigured: () => true,
    newPosts: async () => ({ posts: [{ id: 'abc', subreddit: 'test', is_self: true, author: 'someone', created_utc: now / 1000 - 60,
      selftext: 'look https://github.com/octocat/Hello-World' }] }),
    ownComments: async () => [],
    lookup: async () => ({ fullName: 'octocat/Hello-World', createdAt: '2011-01-26T19:01:12Z', firstCommit: { date: '2011-01-26T19:06:43Z', sha: 'x', message: 'first' } }),
    comment: async () => { bookedAtSend = store.load().attempts.find((a) => a.postId === 'abc')?.status; throw new Error('socket hang up after the request was written'); },
    notify: async (t) => { alerts.push(t); return true; },
    now: () => now,
    random: () => 0.5,
  };
  const r1 = await runOnce(cfg, store, deps);
  const s = store.load();
  let resumeRefused = false;
  try { resume(store); } catch { resumeRefused = true; }
  const checks = {
    'the attempt was on disk as booked when the send started': bookedAtSend === 'booked',
    'run reports a halt': r1 === 'halted after an unknown send',
    'attempt is marked unknown': s.attempts.length === 1 && s.attempts[0].status === 'unknown',
    'bot is halted': !!s.halted,
    'Ben was told': alerts.some((a) => a.startsWith('HALTED')),
    'next run sends nothing': (await runOnce(cfg, store, { ...deps, comment: async () => { throw new Error('must not be called'); } })).startsWith('halted'),
    'resume is refused while the attempt is unsettled': resumeRefused,
  };
  fs.rmSync(dir, { recursive: true, force: true });
  const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);
  return failed.length ? `SELFTEST FAILED: ${failed.join(', ')}` : `selftest ok (${Object.keys(checks).length} checks)`;
}

async function main(argv) {
  const [cmd = 'status', ...rest] = argv;
  const flags = rest.filter((a) => a.startsWith('-'));
  const allowedFlags = cmd === 'run' ? ['--dry-run'] : [];
  const bad = flags.filter((f) => !allowedFlags.includes(f));
  if (bad.length) { console.error(`unknown option ${bad.join(' ')}`); return 2; }
  if (cmd === 'selftest') { const r = await selftest(); console.log(r); return r.startsWith('selftest ok') ? 0 : 1; }
  const cfg = loadConfig();
  const store = makeStore(cfg.stateDir);
  if (cmd === 'init') {
    if (store.exists()) { console.error('state already exists; not touching it'); return 2; }
    store.save(emptyState());
    console.log(`initialised ${store.dir}`);
    return 0;
  }
  if (cmd === 'status') {
    const s = store.load();
    console.log(JSON.stringify({ enabled: cfg.enabled, subreddits: cfg.subreddits, halted: s.halted, paused: store.paused(),
      nextAllowedAt: s.nextAllowedAt ? new Date(s.nextAllowedAt).toISOString() : null, last24h: countToday(s, Date.now()),
      uncertain: s.attempts.filter((a) => a.status === 'unknown' || a.status === 'booked'), recent: s.attempts.slice(-5) }, null, 1));
    return 0;
  }
  if (cmd === 'resume') { console.log(resume(store)); return 0; }
  if (cmd === 'resolve') { console.log(resolveAttempt(store, rest[0], rest[1])); return 0; }
  const deps = realDeps();
  if (cmd === 'run') { const r = await runOnce(cfg, store, deps, { dryRun: flags.includes('--dry-run') }); console.log(r); return r.startsWith('halted') ? 3 : 0; }
  if (cmd === 'reconcile') { const r = await reconcile(cfg, store, deps); console.log(r); return r.startsWith('ok') || r.startsWith('another') ? 0 : 3; }
  console.error('usage: bot.mjs init | run [--dry-run] | reconcile | status | resolve <postId> sent|not-sent | resume | selftest');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.message || e); process.exit(1); });
}
