// ==UserScript==
// @name         Repo Age
// @namespace    https://github.com/yowmamasita/repo-age
// @version      1.2.0
// @description  Shows how old a GitHub repository is, measured from its oldest commit, next to the repository name.
// @author       yowmamasita
// @license      MIT
// @homepageURL  https://github.com/yowmamasita/repo-age
// @supportURL   https://github.com/yowmamasita/repo-age/issues
// @downloadURL  https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js
// @updateURL    https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js
// @match        https://github.com/*
// @icon         https://raw.githubusercontent.com/yowmamasita/repo-age/main/extension/icons/icon-48.png
// @connect      api.github.com
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.listValues
// @grant        GM.registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM.addValueChangeListener
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// ==/UserScript==

// Repo Age 1.2.0 — built from src/ by scripts/build.mjs. https://github.com/yowmamasita/repo-age
// Repo Age core: works out a GitHub repository's age from its oldest commit
// and shows it next to the repository name. Shared by the browser extension
// and the userscript; each wraps it with its own `platform` (storage + token).

const RepoAge = (() => {
  const API = 'https://api.github.com';
  const CACHE_PREFIX = 'repo-age:v3:'; // v3: results carry fetchedAt; older versions are pruned
  const RATE_PREFIX = 'repo-age:ratelimit:';
  const PRUNE_KEY = 'repo-age:pruned:v3';
  const CACHE_MS = 24 * 3600 * 1000; // a day: commit count, pace and last push change
  const EMPTY_CACHE_MS = 3600 * 1000;
  const ERROR_CACHE_MS = 10 * 60 * 1000;
  const BADGE_ID = 'repo-age-badge';

  // First path segments on github.com that are not user or org names.
  const RESERVED = new Set([
    'about', 'account', 'apps', 'articles', 'blog', 'business', 'catalog', 'codespaces', 'collections',
    'contact', 'copilot', 'customer-stories', 'dashboard', 'enterprise', 'enterprises', 'events', 'explore',
    'features', 'gist', 'github-copilot', 'issues', 'join', 'login', 'logout', 'marketplace', 'mobile',
    'new', 'notifications', 'organizations', 'orgs', 'pricing', 'pulls', 'readme', 'search', 'security',
    'settings', 'signup', 'site', 'sponsors', 'stars', 'team', 'teams', 'topics', 'trending', 'users', 'watching',
    'resources', 'solutions', 'partners', 'premium-support', 'sessions', 'password_reset', 'codesearch', 'models',
  ]);
  const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
  const REPO = /^[A-Za-z0-9._-]{1,100}$/;

  /** Parses "/owner/repo/..." into {owner, repo}, or null when the path is not inside a repository. */
  function parseRepo(pathname) {
    const parts = String(pathname || '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const [owner, rawRepo] = parts;
    const repo = rawRepo.replace(/\.git$/i, '');
    if (RESERVED.has(owner.toLowerCase()) || !NAME.test(owner)) return null;
    if (!REPO.test(repo) || repo === '.' || repo === '..') return null;
    return { owner, repo };
  }

  /** Extracts the page number of rel="last" from a GitHub Link header. */
  function lastPage(link) {
    if (!link) return null;
    for (const part of link.split(',')) {
      if (/rel="last"/.test(part)) {
        const m = part.match(/[?&]page=(\d+)/);
        if (m) return Number(m[1]);
      }
    }
    return null;
  }

  /** Human age between two dates, e.g. "4 mo 23 d", "2 y 3 mo", "6 h". */
  function formatAge(from, now = new Date()) {
    const a = new Date(from);
    const b = new Date(now);
    let ms = b - a;
    if (!(ms >= 0)) return 'just now';
    const hours = Math.floor(ms / 3600000);
    if (hours < 1) return 'under 1 h';
    if (hours < 48) return `${hours} h`;
    // Adds whole months, clamping the day to the target month's length (Jan 31 + 1 mo = Feb 28).
    const addMonths = (d, n) => {
      const r = new Date(d);
      r.setUTCDate(1);
      r.setUTCMonth(r.getUTCMonth() + n);
      const lastDay = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
      r.setUTCDate(Math.min(d.getUTCDate(), lastDay));
      return r;
    };
    let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
    let anchor = addMonths(a, months);
    if (anchor > b) { months -= 1; anchor = addMonths(a, months); }
    const days = Math.floor((b - anchor) / 86400000);
    const years = Math.floor(months / 12);
    const mo = months % 12;
    if (years > 0) return mo ? `${years} y ${mo} mo` : `${years} y`;
    if (months > 0) return days ? `${months} mo ${days} d` : `${months} mo`;
    return `${days} d`;
  }

  function ymd(date) {
    return new Date(date).toISOString().slice(0, 10);
  }

  function hasRel(link, rel) {
    return !!link && link.split(',').some((part) => part.includes(`rel="${rel}"`));
  }

  function tokenChangedError() {
    const e = new Error('the GitHub token changed during the lookup');
    e.tokenChanged = true;
    return e;
  }

  /**
   * One GitHub API request. `stillValid()` is asked before every attempt (retries included); when it
   * returns false the token was changed or consent withdrawn, and the request is not sent.
   */
  async function getJson(url, token, fetchImpl, retryDelays = [1500, 4000, 8000], stillValid = null) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const send = async () => {
      // The guard throws a rate-limit error while another lookup's pause is active, and returns false when
      // the token changed.
      if (stillValid && !(await stillValid())) throw tokenChangedError();
      return fetchImpl(url, { headers, credentials: 'omit' });
    };
    // GitHub answers 500 while it computes the cold last page of a huge history
    // (torvalds/linux) and serves it once warm, so retry 5xx with backoff.
    let res = await send();
    for (const wait of retryDelays) {
      if (res.status < 500) break;
      await new Promise((r) => setTimeout(r, wait));
      res = await send();
    }
    if (!res.ok) {
      const err = new Error(`GitHub API ${res.status}`);
      err.status = res.status;
      const retryAfter = Number(res.headers.get('retry-after')) || 0;
      const reset = Number(res.headers.get('x-ratelimit-reset')) || 0;
      let message = '';
      if (res.status === 403) { try { message = String((await res.json()).message || ''); } catch { /* not JSON */ } }
      // Primary limit: 403/429 with remaining 0. Secondary limit: 403/429 with Retry-After, or a 403 whose
      // message says "secondary rate limit" (GitHub does not always send Retry-After).
      if (res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || retryAfter > 0 || /rate limit/i.test(message)))) {
        err.rateLimited = true;
        // Retry-After wins; the reset time only applies when the primary quota is used up.
        const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
        // Otherwise (secondary limit without Retry-After, bare 429) wait at least a minute from this response.
        err.retryAt = retryAfter > 0 ? Date.now() + retryAfter * 1000 : exhausted && reset > 0 ? reset * 1000 : Date.now() + 60000;
      }
      throw err;
    }
    return { body: await res.json(), link: res.headers.get('link') };
  }

  /**
   * Looks up a repository's oldest commit on its default branch, plus when the repository
   * was created on GitHub. GitHub lists commits newest first, so with per_page=1 the last
   * page holds the oldest commit reachable from the branch head. The last-page request is
   * pinned to the head SHA from the first page, so a push in between cannot shift it.
   * Three API requests per repository.
   */
  async function fetchAge(owner, repo, { token, fetchImpl = fetch, retryDelays, stillValid = null, now = Date.now() } = {}) {
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const get = (url) => getJson(url, token, fetchImpl, retryDelays, stillValid);
    const { body: info } = await get(base);
    const branch = encodeURIComponent(info.default_branch || 'HEAD');
    let first;
    let count = null;
    let incomplete = false; // the oldest commit could not be determined; fall back to the creation date
    let page1 = null;
    try {
      page1 = await get(`${base}/commits?per_page=1&sha=${branch}`);
    } catch (e) {
      if (e.status >= 500) incomplete = true;
      else if (e.status !== 409) throw e; // 409 on the first page = repository is empty
    }
    const head = page1 && page1.body[0];
    if (head) {
      const last = lastPage(page1.link);
      if (last && last > 1) {
        count = last;
        try {
          first = (await get(`${base}/commits?per_page=1&sha=${encodeURIComponent(head.sha)}&page=${last}`)).body[0];
        } catch (e) {
          if (e.status >= 500 || e.status === 409 || e.status === 404) first = null; // history changed or timed out
          else throw e;
        }
        if (!first) incomplete = true;
      } else if (hasRel(page1.link, 'next')) {
        incomplete = true; // more pages but no rel="last": the count is unknown
      } else {
        count = 1;
        first = head;
      }
    }
    const validDate = (d) => (d && Number.isFinite(new Date(d).getTime()) ? d : null);
    const result = {
      fullName: info.full_name || `${owner}/${repo}`,
      fetchedAt: new Date(now).toISOString(),
      createdAt: validDate(info.created_at),
      pushedAt: validDate(info.pushed_at),
      defaultBranch: info.default_branch || null,
      commitCount: count,
      empty: !first && !incomplete,
      incomplete,
      firstCommit: null,
    };
    const authored = first?.commit?.author?.date;
    const committed = first?.commit?.committer?.date;
    const dates = [authored, committed].filter(Boolean).map((d) => new Date(d).getTime()).filter((t) => Number.isFinite(t));
    if (first && !dates.length) { first = null; result.incomplete = true; result.empty = false; } // no usable date
    if (first) {
      result.firstCommit = {
        sha: first.sha,
        date: new Date(Math.min(...dates)).toISOString(),
        authorDate: authored || null,
        committerDate: committed || null,
        message: String(first.commit?.message || '').split('\n')[0].slice(0, 120),
        url: first.html_url || `https://github.com/${owner}/${repo}/commit/${first.sha}`,
      };
    }
    return result;
  }

  /** Short non-reversible tag of the token, so cached results never cross token changes. */
  function tokenTag(token) {
    if (!token) return 'anon';
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 16777619) >>> 0;
    return 't' + h.toString(36);
  }

  const safeGet = async (platform, key) => { try { return await platform.get(key); } catch { return undefined; } };
  const safeSet = async (platform, key, value) => { try { await platform.set(key, value); } catch { /* cache is best effort */ } };

  function cachedError(hit) {
    const e = new Error(hit.error || 'rate-limited');
    e.cached = true;
    e.status = hit.status;
    e.rateLimited = !!hit.rateLimited;
    e.retryAt = hit.retryAt;
    return e;
  }

  /**
   * Cached lookup. `platform` provides get(key), set(key, value) and token().
   * Results are cached per token for a day (an hour for empty repositories, ten minutes for
   * incomplete lookups and 404s). A rate limit pauses all lookups for that token until it resets.
   */
  async function lookup(owner, repo, platform, { now = Date.now(), fetchImpl, retried = false, retryDelays } = {}) {
    const token = (await platform.token()) || '';
    const started = Date.now();
    const clock = () => now + (Date.now() - started); // the caller's clock, advancing in real time
    const tag = tokenTag(token);
    const key = `${CACHE_PREFIX}${tag}:${owner}/${repo}`.toLowerCase();
    const rateKey = `${RATE_PREFIX}${tag}`;
    const hit = await safeGet(platform, key);
    if (hit && hit.expires > now) {
      if (hit.error) throw cachedError(hit);
      return hit.data;
    }
    // Rate-limit pauses are immutable entries keyed by their expiry (where the platform can list keys), so two
    // tabs writing at once can't overwrite each other and pruning only ever removes expired ones. The longest
    // live pause wins.
    const readPause = async () => {
      if (!platform.keys) return safeGet(platform, rateKey);
      let best;
      let keys = [];
      try { keys = await platform.keys(); } catch { /* treat as none */ }
      for (const k of keys) {
        if (!k.startsWith(`${rateKey}:`)) continue;
        const v = await safeGet(platform, k);
        if (v && (!best || v.expires > best.expires)) best = v;
      }
      return best;
    };
    const writePause = async (entry) => {
      if (platform.keys) return safeSet(platform, `${rateKey}:${entry.expires}`, entry);
      // One entry (memory-only platforms, a single page): write, read back, rewrite if a shorter one won.
      for (let i = 0; i < 3; i++) {
        const stored = await safeGet(platform, rateKey);
        if (stored && stored.expires >= entry.expires) return undefined;
        await safeSet(platform, rateKey, entry);
      }
      return undefined;
    };
    const limited = await readPause();
    if (limited && limited.expires > now) throw cachedError({ ...limited, rateLimited: true });
    try {
      // The token is checked again before every request and before caching, so a token removed or
      // replaced mid-lookup (or Firefox data consent withdrawn) is never used or cached under the old key.
      const stillValid = async () => {
        const pause = await readPause();
        if (pause && pause.expires > clock()) throw cachedError({ ...pause, rateLimited: true });
        return ((await platform.token()) || '') === token;
      };
      const data = await fetchAge(owner, repo, { token, fetchImpl: fetchImpl || platform.fetch || fetch, stillValid, now, retryDelays });
      if (!(await stillValid())) throw tokenChangedError();
      const ttl = data.incomplete ? ERROR_CACHE_MS : data.empty ? EMPTY_CACHE_MS : CACHE_MS;
      await safeSet(platform, key, { data, expires: now + ttl });
      return data;
    } catch (e) {
      if (e.tokenChanged && !retried) return lookup(owner, repo, platform, { now, fetchImpl, retried: true, retryDelays });
      // Errors are only remembered under the token they were produced with.
      const valid = !e.tokenChanged && !e.cached && ((await platform.token()) || '') === token;
      if (valid && e.rateLimited) {
        // Never shorten an existing pause (on platforms without key listing there is only one entry).
        const existing = await readPause();
        const expires = Math.max(e.retryAt || clock() + 60000, existing && existing.expires > clock() ? existing.expires : 0);
        await writePause({ error: e.message, status: e.status, retryAt: expires, expires });
      } else if (valid && e.status === 404) {
        await safeSet(platform, key, { error: e.message, status: e.status, expires: now + ERROR_CACHE_MS });
      }
      throw e;
    }
  }

  /** Deletes expired cache entries, at most once a day. Needs platform.keys() and platform.remove(keys). */
  async function prune(platform, now = Date.now()) {
    if (!platform.keys || !platform.remove) return 0;
    try {
      const last = await platform.get(PRUNE_KEY);
      if (last && now - last < 86400000) return 0;
      const stale = [];
      for (const k of await platform.keys()) {
        if (/^repo-age:v\d+:/.test(k) && !k.startsWith(CACHE_PREFIX)) { stale.push(k); continue; } // older cache format
        if (k.startsWith('repo-age:pruned') && k !== PRUNE_KEY) { stale.push(k); continue; }
        if (!k.startsWith(CACHE_PREFIX) && !k.startsWith(RATE_PREFIX)) continue;
        const v = await platform.get(k);
        if (!v || !(v.expires > now)) stale.push(k);
      }
      if (stale.length) await platform.remove(stale);
      await platform.set(PRUNE_KEY, now);
      return stale.length;
    } catch {
      return 0;
    }
  }

  /** Average commits per day (or per week when slower) between the oldest commit and now, e.g. "12.4 commits/day". */
  function commitRate(count, since, now = new Date()) {
    const days = (new Date(now) - new Date(since)) / 86400000;
    if (!(count > 1) || !(days >= 1)) return null;
    const perDay = count / days;
    if (perDay >= 1) return `${perDay >= 10 ? Math.round(perDay) : perDay.toFixed(1)} commits/day`;
    const perWeek = perDay * 7;
    return `${perWeek >= 10 ? Math.round(perWeek) : perWeek.toFixed(1)} commits/week`;
  }

  /** Builds badge text, tooltip and link for a lookup result. */
  function describe(data, now = new Date()) {
    if (data.incomplete && data.createdAt) {
      return {
        text: `${formatAge(data.createdAt, now)} on GitHub`,
        title: [`GitHub could not return the oldest commit${data.commitCount ? ` of ${data.commitCount.toLocaleString('en-US')}` : ''} right now; it is retried on a later visit.`,
          `On GitHub since: ${ymd(data.createdAt)}. The commit history may be older.`].join('\n'),
        href: null,
      };
    }
    if (data.incomplete) {
      return { text: 'age unavailable', title: 'GitHub could not return the oldest commit or the creation date right now; it is retried on a later visit.', href: null };
    }
    if (data.empty || !data.firstCommit) {
      return { text: 'no commits yet', title: `${data.fullName} has no commits.`, href: null };
    }
    const fc = data.firstCommit;
    const lines = [
      `Age from oldest commit: ${formatAge(fc.date, now)}`,
      `Oldest commit on ${data.defaultBranch || 'the default branch'}: ${ymd(fc.date)}  ${fc.sha.slice(0, 7)}  "${fc.message}"`,
    ];
    let imported = false;
    if (data.createdAt) {
      lines.push(`On GitHub since: ${ymd(data.createdAt)} (${formatAge(data.createdAt, now)})`);
      imported = new Date(data.createdAt) - new Date(fc.date) > 30 * 86400000;
      if (imported) lines.push('The history is older than the GitHub repository (imported, moved or backdated).');
    }
    if (data.pushedAt) lines.push(`Last push: ${ymd(data.pushedAt)}`);
    // Count and pace are as of the lookup, not as of now: the result may be up to a day old.
    const asOf = data.fetchedAt && Number.isFinite(new Date(data.fetchedAt).getTime()) ? new Date(data.fetchedAt) : new Date(now);
    if (data.commitCount) {
      lines.push(`Commits on ${data.defaultBranch || 'default branch'}: ${data.commitCount.toLocaleString('en-US')}`);
      const rate = commitRate(data.commitCount, fc.date, asOf);
      if (rate) lines.push(`Average pace since the oldest commit: ${rate}`);
    }
    if (data.fetchedAt) lines.push(`Checked ${formatAge(asOf, now) === 'under 1 h' ? 'within the last hour' : `${formatAge(asOf, now)} ago`}.`);
    lines.push('Click to open the oldest commit.');
    return { text: `${formatAge(fc.date, now)} old`, title: lines.join('\n'), href: fc.url, imported };
  }

  const STYLE = `
#${BADGE_ID}{display:inline-flex;align-items:center;gap:4px;margin:0 4px;padding:0 7px;border:1px solid var(--borderColor-default,#d0d7de);
border-radius:2em;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;vertical-align:middle;
color:var(--fgColor-muted,#59636e);text-decoration:none;background:transparent;cursor:pointer}
#${BADGE_ID}:hover{color:var(--fgColor-accent,#0969da);border-color:var(--fgColor-accent,#0969da);text-decoration:none}
#${BADGE_ID} svg{fill:currentColor}`;

  const ICON_PATH = 'M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z';

  function icon(doc) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', ICON_PATH);
    svg.appendChild(path);
    return svg;
  }

  /**
   * Where the badge goes: after the "Public"/"Private" label on the Code tab, else after the
   * repository crumb in the top bar (Issues, Pull requests, file and commit pages).
   */
  function anchorFor(doc, repoPath) {
    const header = doc.querySelector('[data-testid="repo-visibility-label"]')
      || doc.querySelector('#repo-title-component')
      || doc.querySelector('strong[itemprop="name"]');
    if (header) return header;
    if (!repoPath) return null;
    const want = repoPath.toLowerCase();
    for (const a of doc.querySelectorAll('header a[href], [class*="Breadcrumbs"] a[href], .AppHeader-context a[href]')) {
      if ((a.getAttribute('href') || '').toLowerCase() === want) return a;
    }
    return null;
  }

  function render(doc, repoKey, state, repoPath) {
    let badge = doc.getElementById(BADGE_ID);
    if (!doc.getElementById('repo-age-style')) {
      const style = doc.createElement('style');
      style.id = 'repo-age-style';
      style.textContent = STYLE;
      (doc.head || doc.documentElement).appendChild(style);
    }
    if (!badge) {
      badge = doc.createElement('a');
      badge.id = BADGE_ID;
      badge.target = '_self';
    }
    badge.dataset.repo = repoKey;
    badge.replaceChildren(icon(doc), doc.createTextNode(state.text));
    badge.title = state.title || '';
    // Keep "Checked … ago" honest in a tab that stays open: rebuild the tooltip when the pointer arrives.
    badge.onmouseenter = state.data
      ? () => { const d = describe(state.data); badge.title = d.title; badge.lastChild.textContent = d.text; }
      : null;
    if (state.href) badge.href = state.href; else badge.removeAttribute('href');
    const anchor = anchorFor(doc, repoPath);
    if (anchor && anchor.nextSibling !== badge) anchor.insertAdjacentElement('afterend', badge);
    return badge;
  }

  /** Watches a GitHub page (including client-side navigation) and keeps the badge in place. */
  function start(platform, win = window) {
    const doc = win.document;
    let current = null; // repo key whose lookup is running or done
    let gen = 0; // bumps on every navigation, so a late answer for an earlier visit is dropped
    let state = null;
    let timer = null;
    let firstPending = 0;
    let expiryTimer = null;

    async function update() {
      const parsed = parseRepo(win.location.pathname);
      const badge = doc.getElementById(BADGE_ID);
      if (!parsed) { if (badge) badge.remove(); current = null; gen += 1; return; }
      const key = `${parsed.owner}/${parsed.repo}`.toLowerCase();
      const repoPath = `/${parsed.owner}/${parsed.repo}`;
      // Only show on pages with a repository header or crumb, not on user profile tabs or 404s.
      const anchor = anchorFor(doc, repoPath);
      if (!anchor) { if (badge) badge.remove(); return; }
      if (key === current && !(state && state.expires && Date.now() > state.expires)) {
        if (state && state.hidden) { if (badge) badge.remove(); return; }
        if (state && (!badge || badge.dataset.repo !== key || badge.previousElementSibling !== anchor)) render(doc, key, state, repoPath);
        return;
      }
      // A new repository, or the shown result has expired in a long-open tab: look it up (again).
      current = key;
      const mine = ++gen;
      state = { text: 'checking age…', title: 'Repo Age is looking up the oldest commit.' };
      render(doc, key, state, repoPath);
      let next;
      try {
        const data = await lookup(parsed.owner, parsed.repo, platform);
        const fetched = data.fetchedAt ? new Date(data.fetchedAt).getTime() : Date.now();
        next = { ...describe(data), data, expires: fetched + (data.incomplete ? ERROR_CACHE_MS : data.empty ? EMPTY_CACHE_MS : CACHE_MS) };
      } catch (e) {
        if (mine !== gen) return;
        if (e.status === 404) {
          // Not found (or private without a token): hide. No automatic retry; it is looked up again on a token
          // change, or when the repository is opened again after ten minutes.
          state = { hidden: true, expires: Date.now() + ERROR_CACHE_MS };
          const b = doc.getElementById(BADGE_ID); if (b) b.remove();
          clearTimeout(expiryTimer);
          return;
        }
        const until = e.retryAt ? ` until about ${new Date(e.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
        next = e.rateLimited
          ? { text: 'age: rate-limited', title: `GitHub API rate limit reached${until}. Without a token GitHub allows 60 requests an hour (about 20 repositories). ${platform.tokenHelp || ''}`.trim(),
              expires: Math.max(e.retryAt || 0, Date.now() + 60000) }
          : e.status && e.status < 500 && e.status !== 429
            // A 4xx answer won't change by itself (bad token, no access, bad request): no automatic retries;
            // a token change or navigating to the repository again tries again. 5xx and network errors retry.
            ? { text: 'age: unavailable', title: `GitHub refused the lookup (${e.message}). Check the GitHub token in the Repo Age options.` }
            : { text: 'age: unavailable', title: `Repo Age could not reach the GitHub API (${e.message}).`, expires: Date.now() + 60000 };
      }
      if (mine !== gen) return;
      state = next;
      render(doc, key, state, repoPath);
      wakeAt(state.expires);
    }

    // An idle tab gets no DOM events: wake up when the shown result expires so it is looked up again.
    function wakeAt(expires) {
      clearTimeout(expiryTimer);
      if (expires) expiryTimer = setTimeout(schedule, Math.max(1000, expires - Date.now() + 1000));
    }

    // Debounce DOM churn, but never wait more than a second while the page keeps mutating.
    const schedule = () => {
      const t = Date.now();
      if (!timer) firstPending = t;
      clearTimeout(timer);
      timer = setTimeout(() => { timer = null; update(); }, t - firstPending > 1000 ? 0 : 250);
    };
    new MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true });
    for (const ev of ['turbo:load', 'turbo:render', 'pjax:end', 'popstate']) win.addEventListener(ev, schedule);
    // A new or removed token changes what can be seen (private repositories, rate limits): start over.
    if (platform.onTokenChange) platform.onTokenChange(() => { current = null; state = null; schedule(); });
    schedule();
    prune(platform);
  }

  return { parseRepo, lastPage, formatAge, commitRate, fetchAge, lookup, prune, tokenTag, describe, start, BADGE_ID, CACHE_PREFIX };
})();


// Userscript platform: the manager's isolated storage (GM.* or GM_*) for the token and, in normal windows,
// the cache. Without manager storage, or when the window may be private, results are cached in memory for the
// current page only. Nothing ever goes into github.com's localStorage.
(() => {
  const gm4 = typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function' ? GM : null;
  const gm3 = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const info = (typeof GM_info !== 'undefined' && GM_info) || (gm4 && gm4.info) || {};
  // Only some managers (Tampermonkey, Violentmonkey) report private windows. When a manager doesn't say,
  // treat the window as private: nothing is written that might outlive a private window.
  const isPrivate = info.isIncognito !== false;
  const memory = new Map();
  const inMemory = { get: async (k) => memory.get(k), set: async (k, v) => { memory.set(k, v); } };

  if (!gm4 && !gm3) {
    RepoAge.start({ ...inMemory, token: async () => '', tokenHelp: 'Your userscript manager gives this script no storage, so a token cannot be saved.' });
    return;
  }

  const get = async (k) => (gm4 ? gm4.getValue(k) : GM_getValue(k));
  const set = async (k, v) => (gm4 ? gm4.setValue(k, v) : GM_setValue(k, v));
  const del = async (k) => (gm4 && gm4.deleteValue ? gm4.deleteValue(k) : typeof GM_deleteValue === 'function' ? GM_deleteValue(k) : undefined);
  const canList = !!(gm4 && gm4.listValues) || typeof GM_listValues === 'function';
  const list = async () => (gm4 && gm4.listValues ? gm4.listValues() : typeof GM_listValues === 'function' ? GM_listValues() : []);
  const removeAll = async (keys) => { for (const k of keys) await del(k); };

  const platform = isPrivate
    ? { ...inMemory }
    // Without value listing, `keys` is left out so the core keeps rate-limit pauses in a single readable entry.
    : canList ? { get, set, keys: list, remove: removeAll } : { get, set };
  if (isPrivate) {
    // This window writes nothing. Clear cache formats of earlier versions (v1, v2), which nothing prunes any more;
    // current entries and rate-limit pauses belong to normal windows and stay.
    list().then((keys) => removeAll(keys.filter((k) => /^repo-age:v[12]:/.test(k) || k === 'repo-age:pruned'))).catch(() => {});
  }
  // Token changes: from this tab's menu, and from other tabs where the manager reports value changes.
  const tokenListeners = [];
  platform.onTokenChange = (cb) => { tokenListeners.push(cb); };
  const tokenChanged = () => { for (const cb of tokenListeners) cb(); };
  const watch = gm4 && gm4.addValueChangeListener ? gm4.addValueChangeListener.bind(gm4) : typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null;
  if (watch) { try { watch('repo-age:token', (_k, _old, _new, remote) => { if (remote) tokenChanged(); }); } catch { /* not supported */ } }
  platform.token = async () => (await get('repo-age:token')) || '';

  // The token menu works in every window: saving a token is the user's own action and records no browsing.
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
      tokenChanged(); // look the current repository up again with the new token right away
      // dropping cached results from the previous token is best effort
      // (rate-limit pauses stay: they hold whatever token is used)
      try { await removeAll((await list()).filter((k) => k.startsWith('repo-age:') && k !== 'repo-age:token' && !k.startsWith('repo-age:ratelimit:'))); } catch { /* ignore */ }
    });
  }
  RepoAge.start(platform);
})();
