# Changelog

## 1.2.0 (2026-12-21)

- Firefox: the token comes only from the consent-checking background page; cache writes go through it and are refused for token-based results after consent is withdrawn.
- Rate-limit pauses: shared by all lookups, never shortened (immutable entries keyed by expiry), kept when the token changes or the cache is cleared.
- Automatic retries only for 5xx, 429 and network errors; other errors and not-found repositories wait for a token change or the next visit.
- Idle tabs refresh expired results; hovering the badge refreshes its text.
- Userscript: windows that may be private write nothing; obsolete cache formats are cleared; a new token takes effect immediately, also from other tabs where the manager reports it.
- Reddit app (Devvit): Reddit is the only record of what was posted; replies on deleted, removed or edited posts are taken down; post IDs are the only stored data.

## 1.1.0 (2026-12-21)

- Tooltip shows the average pace since the oldest commit (commits per day or week) and when the numbers were checked.
- Results are cached for a day instead of a week, so commit count, pace and last push stay current.
- Firefox: the token is handed out only while data consent is granted, checked before every request; a token removed or replaced mid-lookup is never used again, and nothing is cached under it.
- Firefox: cache writes go through the background page and are refused for token-based results once consent is withdrawn; a failed consent check means no token.
- Parallel lookups honour a shared rate-limit pause and never shorten it; a not-found repository is looked up again after ten minutes or a token change.
- Results from older versions are discarded on upgrade; a long-open tab looks the repository up again once its result expires, and the tooltip's "checked" time stays current.
- Userscript: writes nothing in private windows, or when the manager doesn't say whether the window is private; only mentions the token menu when the manager has one.
- A secondary GitHub rate limit without `Retry-After` pauses for a minute from the moment it is reported, instead of using the primary reset time.
- An unavailable lookup without a creation date says "age unavailable" instead of "no commits yet".
- README and a new guide on spotting AI slop in GitHub repositories.
- Open-source project files: contributing guide, code of conduct, security policy, CI.
- Reddit app (`reddit/`, Devvit): moderators can install it to reply with repository ages on posts that link GitHub repositories. Replaces an earlier external bot design that Reddit's API policy no longer allows.

## 1.0.1 (2026-12-21)

- Secondary GitHub rate limits are recognised even without a `Retry-After` header.
- A history that changes between requests, a last page that disappears and commits without usable dates show the GitHub creation date instead of a wrong age or an error; invalid repository dates are ignored.
- Userscript: uses the userscript manager's own storage (never github.com's), works with both `GM.*` and `GM_*` APIs.

## 1.0.0 (2026-12-21)

First release: badge with the age of the oldest commit on every GitHub repository page, details tooltip, optional GitHub token, Chrome, Firefox, Safari and userscript.
