# Changelog

## 1.1.0 (2026-12-21)

- Tooltip shows the pace since the oldest commit (average commits per day or week).
- README and a new guide on spotting AI slop in GitHub repositories.
- Open-source project files: contributing guide, code of conduct, security policy, CI.

## 1.0.1 (2026-12-21)

- Secondary GitHub rate limits are recognised even without a `Retry-After` header.
- A history that changes between requests, a last page that disappears, commits without usable dates and invalid repository dates show the GitHub creation date instead of a wrong age or an error.
- Userscript: uses the userscript manager's own storage (never github.com's), works with both `GM.*` and `GM_*` APIs.

## 1.0.0 (2026-12-21)

First release: badge with the age of the oldest commit on every GitHub repository page, details tooltip, optional GitHub token, Chrome, Firefox, Safari and userscript.
