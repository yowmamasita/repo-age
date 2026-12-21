# Repo Age

See how old a GitHub repository really is. Repo Age puts a small badge next to the repository name, showing the age of its **oldest commit**:

> ⏱ 4 mo 22 d old

Hover it for details, click it to open that first commit.

- Oldest commit date, hash and message
- When the repository was created on GitHub (and a note when the commit history is older, meaning it was imported)
- Last push and commit count on the default branch

The first commit is the honest age of a project. A repository created last week can carry ten years of history, and a "mature" looking project can be a week-old fork with a squashed history.

## Install

| Browser | Link |
|---|---|
| Firefox | [addons.mozilla.org](https://addons.mozilla.org/firefox/addon/repo-age/) |
| Chrome, Edge, Brave | [Chrome Web Store](https://chromewebstore.google.com/search/Repo%20Age) |
| Safari (macOS) | Mac App Store (in review) |
| Userscript (Tampermonkey, Violentmonkey, Userscripts) | [Greasy Fork](https://greasyfork.org/scripts?q=Repo+Age) · [raw](https://raw.githubusercontent.com/yowmamasita/repo-age/main/userscript/repo-age.user.js) |

## How it works

Three GitHub API requests per repository: the repository itself, the first page of commits on the default branch with `per_page=1` (whose `Link` header gives the commit count), and the last page, which holds the oldest commit. Results are cached for a week.

Without a token GitHub allows 60 requests an hour (about 20 repositories). Add a token with no scopes in the extension options, or through the userscript menu, to raise that to 5,000.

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
