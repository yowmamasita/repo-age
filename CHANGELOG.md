# Changelog

## 1.1.0 (2026-12-21)

- Tooltip shows the average pace since the oldest commit (commits per day or week) and when the numbers were checked.
- Results are cached for a day instead of a week, so commit count, pace and last push stay current.
- A token removed or replaced during a lookup, or Firefox data consent withdrawn, is never used again or cached.
- Userscript: writes nothing in private windows; only mentions the token menu when the manager has one.
- A secondary GitHub rate limit without `Retry-After` pauses for a minute instead of using the primary reset time.
- An unavailable lookup without a creation date says "age unavailable" instead of "no commits yet".
- README and a new guide on spotting AI slop in GitHub repositories.
- Open-source project files: contributing guide, code of conduct, security policy, CI.

## 1.0.1 (2026-12-21)

- Secondary GitHub rate limits are recognised even without a `Retry-After` header.
- A history that changes between requests, a last page that disappears and commits without usable dates show the GitHub creation date instead of a wrong age or an error; invalid repository dates are ignored.
- Userscript: uses the userscript manager's own storage (never github.com's), works with both `GM.*` and `GM_*` APIs.

## 1.0.0 (2026-12-21)

First release: badge with the age of the oldest commit on every GitHub repository page, details tooltip, optional GitHub token, Chrome, Firefox, Safari and userscript.
