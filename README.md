# Repo Age

See how old a GitHub repository really is. Repo Age puts a small badge next to the repository name, showing the age of its **oldest commit**:

> ⏱ 4 mo 22 d old

Hover it for details, click it to open that first commit.

- Oldest commit on the default branch: date, hash and message
- When the repository was created on GitHub, with a note when the history is older than that (imported, moved or backdated)
- Last push and commit count on the default branch

The first commit is usually a better measure of a project's age than its GitHub creation date. A repository created last week can carry ten years of history, and a mature looking project can be a week-old fork with a squashed history.

Some limits: commit dates are set by whoever made the commit and can be backdated. "Oldest" means the last commit in GitHub's listing of the default branch, which is the root commit in almost all repositories but is not guaranteed to have the earliest timestamp when a history has several roots or rewritten dates. When GitHub cannot return that commit (it sometimes times out on histories with over a million commits), the badge shows the GitHub creation date instead, labelled "on GitHub", and tries again on a later visit.

## Install

| Browser | Where | Status |
|---|---|---|
| Userscript (Tampermonkey, Violentmonkey, Greasemonkey, Userscripts) | [Greasy Fork](https://greasyfork.org/scripts/612114-repo-age) · [raw](https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js) | live |
| Firefox | [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/repo-age/) | in Mozilla review |
| Safari (macOS) | [Mac App Store](https://apps.apple.com/app/id6850031342) | in App Review |
| Chrome, Edge, Brave | Chrome Web Store | coming soon; meanwhile load `extension/` unpacked |

## How it works

Three GitHub API requests per repository: the repository itself, the first page of commits on the default branch with `per_page=1` (its `Link` header gives the commit count), and the last page, pinned to the head commit from the first page, which holds the oldest commit. Results are cached for a week, separately for each token. When GitHub reports a rate limit, all lookups pause until it resets.

Without a token GitHub allows 60 requests an hour (about 20 repositories). A token with no scopes raises that to 5,000: paste it in the extension options, or in the userscript use your manager's menu (Repo Age › Set GitHub token).

## Develop

```bash
npm test          # unit tests
npm run build     # builds extension/content.js, extension/manifest.json, userscript/, dist/*.zip
```

Edit `src/`, never the built files. Load `extension/` unpacked in Chrome or with `about:debugging` in Firefox.

## Privacy

Nothing is collected. See [PRIVACY.md](PRIVACY.md).

## License

MIT
