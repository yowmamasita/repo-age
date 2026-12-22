# Repo Age

Edit this file to update project instructions. `AGENTS.md` is a relative symlink
to it. See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution workflow and
[README.md](README.md) for installation and known limitations.

## What the age means

Use the oldest commit GitHub lists on the default branch. Pin the last page
to the head SHA from the first page so a push cannot shift pagination. Use
the earlier valid author or committer date. Keep the GitHub creation date
separate. If history is unavailable, label the fallback age “on GitHub”.
Reserve “no commits yet” for an empty repository. A last push can be on any
branch. Age alone cannot establish trustworthiness.

## Where to make changes

- Keep shared lookup, caching and age logic in `src/core.js`. Keep the browser
  core free of runtime dependencies. The adapters are `src/platform-extension.js`
  and `src/platform-userscript.js`.
- Edit `extension/manifest.template.json` for the base manifest. Firefox
  overrides live in `scripts/build.mjs`. Its background page
  (`extension/background-firefox.js`) checks consent before releasing a token
  or caching authenticated results. Preserve those checks and the private
  browsing rules in [PRIVACY.md](PRIVACY.md).
- Safari uses the generated extension through the Xcode project in `safari/Repo Age/`.
  Store assets and App Store Connect scripts live in `store/`.
- Run `npm run build` at the root to regenerate `extension/content.js`,
  `extension/manifest.json`, `userscript/repo-age.user.js` and
  `reddit/src/server/vendor/core.cjs`. Commit changed outputs with their source.
  Update `reddit/src/server/vendor/core.d.cts` by hand if the shared API changes.
  The build replaces `dist/`. Keep that directory out of Git.

## Verify changes

Use Node 24 and `zip` to match [CI](.github/workflows/ci.yml). Add a regression
test for each fix. Run both suites for shared logic changes.

```sh
npm test
npm run build
npx --yes web-ext@8 lint --source-dir dist/firefox --self-hosted=false --warnings-as-errors
(cd reddit && npm ci && npm test)
```

After staging intended generated changes, run
`git diff --exit-code -- extension userscript reddit/src/server/vendor`
to catch unstaged differences. For browser changes, load `extension/` unpacked
in Chromium and `dist/firefox/` in Firefox via `about:debugging`. Check GitHub
navigation between repositories and non-repository pages, the badge link,
and affected privacy or token flows. Record the browsers and sign-in state.

## Reddit

The [Devvit app](reddit/README.md) has its own version. Edit reply formatting,
eligibility and cleanup in `reddit/src/server/app.ts`. Runtime adapters live in
`reddit/src/server/server.ts`. Test with `reddit/src/server/app.test.ts`.

- Reply once per eligible post, covering up to three repositories. Reserve the
  reply and queue a check before sending. If the outcome is uncertain, reconcile
  against the app's comments on Reddit. Never resend blindly.
- Reply with one table, a row per repository. Link the date and short SHA to `/commit/<full SHA>` and the count to `/commits/`.
  Build both URLs from the repository path in the post, even after a rename.
  Cleanup reads those links back and removes replies for missing repositories.
  Omit the commit link if the SHA is unavailable or invalid.
- For an authorized rollout, test in `r/repo_age_dev` first. Read the rendered
  reply back, check each destination and verify edit and deletion handling
  when it changes. After an upgrade, verify the installed version, automatic
  reply setting and daily cap. Follow [Reddit privacy rules](reddit/PRIVACY.md).

## Release checks

Verify each channel independently. Record public and pending versions separately.
Check the version inside the served userscript and the public Chrome listing.
Use Mozilla's developer status and App Store Connect for unpublished builds.
Check [Devvit Review Status](https://developers.reddit.com/apps/repo-age/review-status)
for approval and `npx devvit list installs` from `reddit/` for installed versions.
An install count alone does not establish public approval.

**Last verified 2026-12-22.** [GitHub](https://github.com/yowmamasita/repo-age/releases/tag/v1.2.0),
[Greasy Fork](https://greasyfork.org/scripts/612114-repo-age) and the
[Chrome Web Store](https://chromewebstore.google.com/detail/repo-age/bkidiaaanlgikoojffgmdgchekpclgdk)
had 1.2.0 live. [Reddit](https://developers.reddit.com/apps/repo-age) had
0.0.12 public. [Firefox](https://addons.mozilla.org/firefox/addon/repo-age/)
and [Safari for macOS](https://apps.apple.com/app/id6850031342) were awaiting
initial review of 1.0.0. Recheck before acting. After each initial approval,
prepare the current browser release for that store and refresh the README
install section when the public version changes.

For browser releases, set the version in the root `package.json` and rebuild.
Greasy Fork syncs from `main`, so check the generated userscript's `@version`
before pushing user-facing changes. Keep signing material, credentials and
private account details out of the repository. A status check grants no
permission to publish, upgrade installations or send messages.
