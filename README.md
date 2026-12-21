# Repo Age

**How old is this repository, really?** Repo Age puts a small badge next to every GitHub repository's name showing the age of its oldest commit. Hover it for the details, click it to open that first commit.

> ⏱ 21 y 8 mo old

![Repo Age on the Linux kernel repository: a badge next to the name and the details on hover](store/screenshot-dark.png)

Free, open source (MIT), no tracking. Works in Chrome, Edge, Brave, Firefox and Safari, and as a userscript in Tampermonkey, Violentmonkey and other managers that give scripts their own storage.

## Why: AI slop is cheap to make and hard to spot

AI tools made it easy to produce a repository that looks mature in an afternoon: a polished README, badges, a benchmark table, a feature list, a "production-ready" claim and a thousand commits. Some of these projects are excellent. Others are slop: generated, unreviewed and untested, sometimes describing features or numbers the code doesn't back up. From the repository page alone, the two can look the same.

Before you install, depend on, star or recommend something, it helps to know how far back its history goes. GitHub doesn't show that on the page: the creation date isn't there, and a commit count says nothing about time.

Repo Age answers it at a glance, on every repository page:

| What you see | What it tells you |
|---|---|
| **Age of the oldest commit** | How far back the history visible on GitHub goes. Work may have started earlier elsewhere, and dates can be set by hand. A "battle-tested" claim on a three-week history deserves a closer look. |
| **On GitHub since** | When the repository was created. A much older history usually means it was imported or moved, which is common and fine. |
| **Commits and pace** | Commits on the default branch and the average per day since the first one. Busy projects with many contributors are fast (Linux averages about 190 a day), so compare the pace with the number of people behind it. |
| **Last push** | When something last changed on the default branch or any other branch. Not the same as whether anyone maintains it. |

None of these is a verdict, and none says anything about a particular project's quality or its authors. Young projects can be great, fast histories are normal for some teams and bots, and AI-assisted code is not slop by itself. Slop is code nobody understood, tested or stands behind. Repo Age gives you one honest fact to start from. The guide [Spotting AI slop in GitHub repositories](docs/spotting-ai-slop.md) lists the other signals worth checking and what each one can and cannot tell you.

## Install

| Browser | Where | Status |
|---|---|---|
| Userscript (Tampermonkey, Violentmonkey, Greasemonkey, Userscripts) | [Greasy Fork](https://greasyfork.org/scripts/612114-repo-age) · [raw file](https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js) | live |
| Firefox | [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/repo-age/) | in Mozilla review |
| Chrome, Edge, Brave | [Chrome Web Store](https://chromewebstore.google.com/detail/bkidiaaanlgikoojffgmdgchekpclgdk) | in review; meanwhile load the zip from [Releases](https://github.com/yowmamasita/repo-age/releases) unpacked |
| Safari (macOS) | [Mac App Store](https://apps.apple.com/app/id6850031342) | in App Review |
| Reddit communities (for moderators) | [Repo Age for Reddit](reddit/README.md), a Devvit app that replies to posts linking GitHub repositories | in Reddit's app review |

## What exactly it measures

"Oldest commit" is the last commit in GitHub's listing of the default branch. In almost every repository that is the root commit. It is not guaranteed to be the earliest timestamp when a history has several roots or rewritten dates. Commit dates are set by whoever made the commit, so they can be backdated: Repo Age shows the earlier of the author and committer dates and tells you when the history is older than the repository itself.

When GitHub cannot return the oldest commit (it sometimes times out on histories with more than a million commits), the badge shows the GitHub creation date instead, labelled "on GitHub", and tries again on a later visit.

## How it works

Three GitHub API requests per repository: the repository itself; the first page of commits on the default branch with `per_page=1`, whose `Link` header gives the commit count; and the last page, pinned to the head commit from the first page, which holds the oldest commit. Results are cached on your device for a day, separately for each token; the tooltip says when they were checked. When GitHub reports a rate limit, all lookups pause until it resets.

Without a token GitHub allows 60 requests an hour, about 20 repositories. A token with no scopes raises that to 5,000: paste it in the extension options, or in the userscript use your manager's menu (Repo Age › Set GitHub token) if it has one.

## Privacy

Nothing is collected and there is no server. Your browser asks api.github.com about the repository you are viewing, and nothing else leaves it. See [PRIVACY.md](PRIVACY.md).

## How this project was built, and what keeps it from being slop

Repo Age was written with AI: Claude Code (Claude Opus) wrote most of the code, and OpenAI's Codex reviewed it adversarially. Commits made this way say so in a `Co-Authored-By` line. The maintainer decided what to build and where it ships; the tools did the writing and the checking described below.

The same standard we ask of other projects applies here:

- **Tested.** Unit tests for the age math, pagination, caching, rate limits, token changes and edge cases, run by CI on pushes to `main` and on pull requests. The parts unit tests can't reach (client-side navigation, browser storage, private windows, consent prompts) were checked by hand in real Chromium and Firefox on live GitHub pages, including profile and 404 pages, rate limits and repositories with over a million commits.
- **Reviewed.** Changes were reviewed adversarially by a second model (Codex) over many passes, each round of findings fixed and reviewed again. The reviews caught real problems, among them a wrong age on repositories with incomplete pagination, a race on fast navigation, private-window caching, a token still used after Firefox consent was withdrawn, and claims in these docs that went further than the facts. Fixes and their tests are in the commit history; behaviour only a browser can show (navigation, storage, consent) was checked by hand. A first Reddit bot design failed review and Reddit's own policy, so it was replaced by a Devvit app, which was tested end to end on a test community (reply, edit, delete). The last passes kept finding narrower edge cases; the ones not fixed are listed below rather than chased forever.
- **Honest about limits.** The section above says what the numbers mean and where they can mislead.
- **Small.** No runtime dependencies, and one core file (`src/core.js`) shared by every browser and the Reddit app.

## Known limitations

- Several tabs looking up the same repository at the same moment can each make the requests; results are the same, only the rate limit is spent faster.
- Safari before version 18 doesn't tell extensions which windows are private, so results are cached there as in normal windows. Userscript managers that don't report private windows get no cache at all.
- Reddit app: the check queue's updates are not fully transactional, so two events for the same post at the same instant can merge imperfectly; the next event or the hourly check settles it. Cleanup lists up to 5,000 top-level comments per post, and the hourly task works through 10 posts per run.
- Reddit app: after GitHub rate-limits one post's lookups, the next post still tries once.

## Develop

```bash
npm test          # unit tests
(cd reddit && npm ci && npm test)   # the Reddit app: types, lint, tests, bundle
npm run build     # builds extension/content.js, manifests, userscript/, dist/*.zip
```

Edit `src/`, never the generated files. Load `extension/` unpacked in Chrome, or `dist/firefox` with `about:debugging` in Firefox. The Safari app is in `safari/` (Xcode), the Reddit app in `reddit/` (Devvit). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
