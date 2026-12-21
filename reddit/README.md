# Repo Age for Reddit

A moderator tool that replies to new text posts linking GitHub repositories with how old each repository is: the date of its oldest commit, when it was created on GitHub, and its commit count.

Why: AI tools made it easy to publish a repository that looks mature in a day. Age is one quick, factual signal for readers deciding how much to trust a project. It is not a verdict; the reply says so.

## What it does

- When someone submits a **text post** whose body links up to three `github.com/<owner>/<repo>` repositories, the app replies once with a small table: oldest commit date, age, date the repository was created on GitHub, commit count.
- Link posts, removed posts and posts without GitHub links are ignored. It never replies twice to the same post.
- Moderators can also reply on demand from a post's mod menu: **Repo Age: reply with repository ages**.

## Settings (per community)

| Setting | Default | |
|---|---|---|
| Reply automatically | on | Off: only the mod-menu action replies. |
| Most automatic replies per day | 10 | 1 to 50. Mod-menu replies don't count. |

## Fetch Domains

The app requests the following domain:

- `api.github.com`: the public GitHub REST API. For each linked repository the app reads the repository's public metadata and two one-item pages of its public commit list, which give the oldest commit and the commit count. No Reddit data is sent there: only the owner and repository name from the link.

## Data

The app stores, in this community's app storage: a marker per handled post (30 days, to never reply twice), a daily reply counter (2 days), and cached public GitHub results (up to a day). It stores no user data and sends nothing anywhere except the GitHub API calls above.

- Privacy policy: https://github.com/yowmamasita/repo-age/blob/main/reddit/PRIVACY.md
- Terms: https://github.com/yowmamasita/repo-age/blob/main/reddit/TERMS.md
- Source: https://github.com/yowmamasita/repo-age (MIT)
- Questions and bugs: https://github.com/yowmamasita/repo-age/issues
