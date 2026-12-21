# Repo Age

**How old is this repository, really?** Repo Age puts a small badge next to every GitHub repository's name showing the age of its oldest commit. Hover it for the details, click it to open that first commit.

> ⏱ 4 mo 22 d old

![Repo Age on a GitHub repository page](store/screenshot-dark.png)

Free, open source (MIT), no tracking. Works in Chrome, Edge, Brave, Firefox, Safari and any userscript manager.

## Why: AI slop is cheap to make and hard to spot

AI tools made it easy to produce a repository that looks mature in an afternoon: a polished README, badges, a benchmark table, a feature list, a "production-ready" claim and a thousand commits. Some of these projects are excellent. Many are slop: generated, unreviewed, untested, and abandoned as fast as they appeared, sometimes with invented features or numbers.

Before you install, depend on, star or recommend something, the first question worth asking is how long it has existed. GitHub hides that well. The "created" date isn't on the page, the commit count says nothing about time, and a project can be a week old and look like a decade of work.

Repo Age answers it at a glance, on every repository page:

| What you see | What it tells you |
|---|---|
| **Age of the oldest commit** | How long the project has existed. A "battle-tested" library that is three weeks old deserves a closer look. |
| **On GitHub since** | When the repository was created. If the history is much older, it was imported or moved (common and fine), or its dates were set by hand. |
| **Commits and pace** | Commits on the default branch and the average per day since the first one. A pace of dozens a day for months is worth noticing; so is one huge first commit. |
| **Last push** | Whether anyone still works on it. |

None of these is a verdict. Young projects can be great, fast commit histories are normal for some teams and bots, and AI-assisted code is not slop by itself. Slop is code nobody understood, tested or stands behind. Repo Age gives you one honest fact to start from. The guide [Spotting AI slop in GitHub repositories](docs/spotting-ai-slop.md) lists the other signals worth checking and what each one can and cannot tell you.

## Install

| Browser | Where | Status |
|---|---|---|
| Userscript (Tampermonkey, Violentmonkey, Greasemonkey, Userscripts) | [Greasy Fork](https://greasyfork.org/scripts/612114-repo-age) · [raw file](https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js) | live |
| Firefox | [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/repo-age/) | in Mozilla review |
| Chrome, Edge, Brave | [Chrome Web Store](https://chromewebstore.google.com/detail/bkidiaaanlgikoojffgmdgchekpclgdk) | in review; meanwhile load the zip from [Releases](https://github.com/yowmamasita/repo-age/releases) unpacked |
| Safari (macOS) | [Mac App Store](https://apps.apple.com/app/id6850031342) | in App Review |

## What exactly it measures

"Oldest commit" is the last commit in GitHub's listing of the default branch. In almost every repository that is the root commit. It is not guaranteed to be the earliest timestamp when a history has several roots or rewritten dates. Commit dates are set by whoever made the commit, so they can be backdated: Repo Age shows the earlier of the author and committer dates and tells you when the history is older than the repository itself.

When GitHub cannot return the oldest commit (it sometimes times out on histories with more than a million commits), the badge shows the GitHub creation date instead, labelled "on GitHub", and tries again on a later visit.

## How it works

Three GitHub API requests per repository: the repository itself; the first page of commits on the default branch with `per_page=1`, whose `Link` header gives the commit count; and the last page, pinned to the head commit from the first page, which holds the oldest commit. Results are cached on your device for a week, separately for each token. When GitHub reports a rate limit, all lookups pause until it resets.

Without a token GitHub allows 60 requests an hour, about 20 repositories. A token with no scopes raises that to 5,000: paste it in the extension options, or in the userscript use your manager's menu (Repo Age › Set GitHub token).

## Privacy

Nothing is collected and there is no server. Your browser asks api.github.com about the repository you are viewing, and nothing else leaves it. See [PRIVACY.md](PRIVACY.md).

## How this project was built, and what keeps it from being slop

Repo Age was written with AI: Claude Code (Claude Opus) wrote most of the code, and OpenAI's Codex reviewed it adversarially. Commits made this way say so in a `Co-Authored-By` line. A human decided what to build, read the reviews and approved what shipped.

The same standard we ask of other projects applies here:

- **Tested.** Unit tests for the age math, pagination, caching, rate limits and edge cases (`npm test`, run by CI on every push), plus end-to-end runs of the extension in real Chromium and Firefox and of the userscript on live GitHub pages: client-side navigation, profile and 404 pages, rate limits, and repositories with over a million commits.
- **Reviewed.** Every change went through adversarial review by a second model (Codex) until a pass found nothing serious. The extension's reviews found 16 real problems, among them a wrong age on repositories with incomplete pagination, a race on fast navigation, private-window caching and userscript token storage. All are fixed, bugs with a regression test each. A first Reddit bot design failed review and Reddit's own policy, so it was replaced (see `reddit/`).
- **Honest about limits.** The section above says what the numbers mean and where they can mislead.
- **Small.** No runtime dependencies; under 500 lines of source in `src/` that you can read in one sitting.

## Develop

```bash
npm test          # unit tests (core and Reddit app)
npm run build     # builds extension/content.js, manifests, userscript/, dist/*.zip
```

Edit `src/`, never the generated files. Load `extension/` unpacked in Chrome, or `dist/firefox` with `about:debugging` in Firefox. The Safari app is in `safari/` (Xcode). See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
