# Contributing to Repo Age

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

- Check the [open issues](https://github.com/yowmamasita/repo-age/issues). For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Keep the project small and dependency-free at runtime. The core (`src/core.js`) runs unchanged in the extension, the userscript and the Safari app.

## Setup

Node 22 or newer, and the `zip` command for `npm run build` (preinstalled on macOS and most Linux distributions).

```bash
git clone https://github.com/yowmamasita/repo-age
cd repo-age
npm test
npm run build
```

Edit files in `src/`, never the generated ones (`extension/content.js`, `extension/manifest.json`, `userscript/repo-age.user.js`, `dist/`). Commit the regenerated files together with your source change; CI checks they match.

Try your change in a real browser: load `extension/` unpacked in Chrome (`chrome://extensions`, Developer mode, Load unpacked), or `dist/firefox` via `about:debugging` in Firefox.

## Pull requests

- One topic per pull request, with a test for every bug fix and every behaviour change.
- Say how you tested it in a browser (which pages, signed in or out).
- Bump the version in `package.json` only when preparing a release.

## AI-assisted contributions

Welcome, on the same terms as any other: you understand every line you submit, you ran the tests, you tried it in a browser, and the description says what was generated. Pull requests that look like unreviewed generated code (unrelated rewrites, invented APIs, failing tests, descriptions that don't match the diff) will be closed. See [Spotting AI slop](docs/spotting-ai-slop.md) for what we look for, in our own code too.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
