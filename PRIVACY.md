# Repo Age privacy policy

Last updated: 21 December 2026

Repo Age has no server, no analytics and no tracking. The developer receives no data from it.

## What leaves your browser, and to whom

When you open a page of a repository on github.com, Repo Age asks the GitHub REST API (api.github.com) about that repository: its details and two pages of its commit list. GitHub therefore receives the owner and name of the repository you are viewing, plus the usual request data (your IP address, browser user agent), just as it does when you browse the same page. No cookies are sent with these requests. Nothing is sent anywhere else.

If you save a GitHub token, it is sent with these requests, and only to api.github.com, to raise GitHub's rate limit. In Firefox, saving a token asks for your consent to share authentication information; withdrawing that consent deletes the token and the results looked up with it.

## What is stored on your device

- Lookup results (repository name, oldest commit date, hash and message, creation date, last push, commit count) in the extension's local storage, or your userscript manager's storage. Each result expires after a day (an hour or ten minutes for empty or failed lookups) and is no longer used. Expired entries are deleted the next time you open a GitHub page, at most once a day, so one can stay on disk longer if you don't visit GitHub. "Clear cached ages" in the extension options deletes all of them at once.
- The optional GitHub token, in the same storage, until you remove it.
- In private or incognito windows the extension writes nothing: results live in memory for that page only. Safari before version 18 does not tell extensions which windows are private, so there results are cached as in a normal window.
- The userscript writes results only when your manager reports a normal (non-private) window, as Tampermonkey and Violentmonkey do; otherwise they stay in memory for that page. It stores nothing if your manager gives it no storage of its own, and never uses github.com's own localStorage. Expired entries can only be deleted if your manager lets scripts list and delete their values; otherwise they stay in the manager's storage (unused) until you remove the script.

## Chrome Web Store: Limited Use

The use of information received from GitHub and the browser adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Data is used only to show a repository's age on the page you are viewing. It is not sold, not transferred to third parties, not used for advertising, and not used to determine creditworthiness or for lending.

## Contact

Questions and requests: https://github.com/yowmamasita/repo-age/issues
