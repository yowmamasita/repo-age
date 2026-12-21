// ==UserScript==
// @name         Repo Age
// @namespace    https://github.com/yowmamasita/repo-age
// @version      1.0.0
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
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

// Repo Age 1.0.0 — built from src/ by scripts/build.mjs. https://github.com/yowmamasita/repo-age
// Repo Age core: works out a GitHub repository's age from its oldest commit
// and shows it next to the repository name. Shared by the browser extension
// and the userscript; each wraps it with its own `platform` (storage + token).

const RepoAge = (() => {
  const API = 'https://api.github.com';
  const CACHE_PREFIX = 'repo-age:v1:';
  const CACHE_MS = 7 * 24 * 3600 * 1000; // the first commit of a repo practically never changes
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

  async function getJson(url, token, fetchImpl, retryDelays = [1500, 4000, 8000]) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    // GitHub answers 500 while it computes the cold last page of a huge history
    // (torvalds/linux) and serves it once warm, so retry 5xx with backoff.
    let res = await fetchImpl(url, { headers, credentials: 'omit' });
    for (const wait of retryDelays) {
      if (res.status < 500) break;
      await new Promise((r) => setTimeout(r, wait));
      res = await fetchImpl(url, { headers, credentials: 'omit' });
    }
    if (!res.ok) {
      const err = new Error(`GitHub API ${res.status}`);
      err.status = res.status;
      err.rateLimited = (res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0';
      if (res.status === 429) err.rateLimited = true;
      throw err;
    }
    return { body: await res.json(), link: res.headers.get('link') };
  }

  /**
   * Looks up a repository's oldest commit on its default branch (newest first,
   * so it is the last item of the last page with per_page=1), plus when the
   * repository was created on GitHub. Three API requests per repository.
   */
  async function fetchAge(owner, repo, { token, fetchImpl = fetch, retryDelays } = {}) {
    const base = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const get = (url) => getJson(url, token, fetchImpl, retryDelays);
    const { body: info } = await get(base);
    const branch = encodeURIComponent(info.default_branch || 'HEAD');
    let first;
    let count = null;
    let timedOut = false;
    try {
      const page1 = await get(`${base}/commits?per_page=1&sha=${branch}`);
      const last = lastPage(page1.link);
      if (last && last > 1) {
        count = last;
        first = (await get(`${base}/commits?per_page=1&sha=${branch}&page=${last}`)).body[0];
      } else {
        count = page1.body.length;
        first = page1.body[0];
      }
    } catch (e) {
      if (e.status >= 500) timedOut = true; // fall back to the GitHub creation date
      else if (e.status !== 409) throw e; // 409 = repository is empty
    }
    const result = {
      fullName: info.full_name || `${owner}/${repo}`,
      createdAt: info.created_at || null,
      pushedAt: info.pushed_at || null,
      defaultBranch: info.default_branch || null,
      commitCount: count,
      empty: !first && !timedOut,
      timedOut,
      firstCommit: null,
    };
    if (first) {
      const authored = first.commit?.author?.date;
      const committed = first.commit?.committer?.date;
      const dates = [authored, committed].filter(Boolean).map((d) => new Date(d).getTime());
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

  /** Cached lookup. `platform` provides get(key), set(key, value) and token(). */
  async function lookup(owner, repo, platform, { now = Date.now(), fetchImpl } = {}) {
    const key = CACHE_PREFIX + `${owner}/${repo}`.toLowerCase();
    const hit = await platform.get(key);
    if (hit && hit.expires > now) {
      if (hit.error) { const e = new Error(hit.error); e.cached = true; e.rateLimited = hit.rateLimited; e.status = hit.status; throw e; }
      return hit.data;
    }
    const token = await platform.token();
    try {
      const data = await fetchAge(owner, repo, { token, fetchImpl: fetchImpl || platform.fetch || fetch });
      await platform.set(key, { data, expires: now + (data.timedOut ? ERROR_CACHE_MS : CACHE_MS) });
      return data;
    } catch (e) {
      if (e.status === 404 || e.rateLimited) {
        await platform.set(key, { error: e.message, status: e.status, rateLimited: !!e.rateLimited, expires: now + ERROR_CACHE_MS });
      }
      throw e;
    }
  }

  /** Builds badge text, tooltip and link for a lookup result. */
  function describe(data, now = new Date()) {
    if (data.timedOut && data.createdAt) {
      return {
        text: `${formatAge(data.createdAt, now)} on GitHub`,
        title: [`GitHub timed out looking up the oldest commit${data.commitCount ? ` of ${data.commitCount.toLocaleString('en-US')}` : ''}; it will be retried on a later visit.`,
          `On GitHub since: ${ymd(data.createdAt)}. The commit history may be older.`].join('\n'),
        href: null,
      };
    }
    if (data.empty || !data.firstCommit) {
      return { text: 'no commits yet', title: `${data.fullName} has no commits.`, href: null };
    }
    const fc = data.firstCommit;
    const lines = [
      `Age from oldest commit: ${formatAge(fc.date, now)}`,
      `Oldest commit: ${ymd(fc.date)}  ${fc.sha.slice(0, 7)}  "${fc.message}"`,
    ];
    let imported = false;
    if (data.createdAt) {
      lines.push(`On GitHub since: ${ymd(data.createdAt)} (${formatAge(data.createdAt, now)})`);
      imported = new Date(data.createdAt) - new Date(fc.date) > 30 * 86400000;
      if (imported) lines.push('History predates the GitHub repo: it was imported or pushed later.');
    }
    if (data.pushedAt) lines.push(`Last push: ${ymd(data.pushedAt)}`);
    if (data.commitCount) lines.push(`Commits on ${data.defaultBranch || 'default branch'}: ${data.commitCount.toLocaleString('en-US')}`);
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
    if (state.href) badge.href = state.href; else badge.removeAttribute('href');
    const anchor = anchorFor(doc, repoPath);
    if (anchor && anchor.nextSibling !== badge) anchor.insertAdjacentElement('afterend', badge);
    return badge;
  }

  /** Watches a GitHub page (including client-side navigation) and keeps the badge in place. */
  function start(platform, win = window) {
    const doc = win.document;
    let current = null; // repo key whose lookup is running or done
    let state = null;
    let timer = null;

    async function update() {
      const parsed = parseRepo(win.location.pathname);
      const badge = doc.getElementById(BADGE_ID);
      if (!parsed) { if (badge) badge.remove(); current = null; return; }
      const key = `${parsed.owner}/${parsed.repo}`.toLowerCase();
      const repoPath = `/${parsed.owner}/${parsed.repo}`;
      // Only show on pages with a repository header or crumb, not on user profile tabs or 404s.
      const anchor = anchorFor(doc, repoPath);
      if (!anchor) { if (badge) badge.remove(); return; }
      if (key === current) {
        if (state && (!badge || badge.dataset.repo !== key || badge.previousElementSibling !== anchor)) render(doc, key, state, repoPath);
        return;
      }
      current = key;
      state = { text: 'checking age…', title: 'Repo Age is looking up the oldest commit.' };
      render(doc, key, state, repoPath);
      try {
        const data = await lookup(parsed.owner, parsed.repo, platform);
        if (current !== key) return;
        state = describe(data);
      } catch (e) {
        if (current !== key) return;
        if (e.status === 404) { state = null; const b = doc.getElementById(BADGE_ID); if (b) b.remove(); return; }
        state = e.rateLimited
          ? { text: 'age: rate-limited', title: 'GitHub API rate limit reached (60 lookups per hour without a token). Add a GitHub token in the Repo Age options to raise it to 5,000.' }
          : { text: 'age: unavailable', title: `Repo Age could not reach the GitHub API (${e.message}).` };
      }
      render(doc, key, state, repoPath);
    }

    const schedule = () => { clearTimeout(timer); timer = setTimeout(update, 250); };
    new MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true });
    for (const ev of ['turbo:load', 'turbo:render', 'pjax:end', 'popstate']) win.addEventListener(ev, schedule);
    schedule();
  }

  return { parseRepo, lastPage, formatAge, fetchAge, lookup, describe, start, BADGE_ID };
})();


// Userscript platform: GM storage when the manager grants it, localStorage otherwise.
(() => {
  const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  const read = (key) => {
    if (hasGM) return GM_getValue(key);
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : undefined; } catch { return undefined; }
  };
  const write = (key, value) => {
    if (hasGM) return GM_setValue(key, value);
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  };
  const platform = {
    get: async (key) => read(key),
    set: async (key, value) => write(key, value),
    token: async () => read('repo-age:token') || '',
  };
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Set GitHub token (optional)', () => {
      const t = prompt('GitHub token for Repo Age (raises the API limit from 60 to 5,000 lookups per hour; no scopes needed). Leave empty to remove it.', read('repo-age:token') || '');
      if (t !== null) write('repo-age:token', t.trim());
    });
  }
  RepoAge.start(platform);
})();
