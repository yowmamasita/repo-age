# Repo Age for Reddit

A moderator tool that replies to new text posts linking GitHub repositories with how old each repository is: the date of its oldest commit, when it was created on GitHub, and its commit count.

Why: AI tools made it easy to publish a repository that looks mature in a day. Age is one quick, factual signal for readers deciding how much to trust a project. It is not a verdict, and the reply says so.

## What it does

- After Reddit has accepted a new **text post** (its safety checks done), the app looks for links to up to three GitHub repositories in the body (link destinations and bare URLs whose host is github.com, not text inside code) and replies once with a small table: oldest commit date, age, date the repository was created on GitHub, commit count. The reply contains no links except to those repositories.
- It ignores link posts, crossposts, galleries, polls, removed, locked or archived posts, and posts older than 29 days. It checks the post again right before replying and never replies twice to the same post.
- If the post is deleted, the app deletes its reply. If the post is edited so it no longer links the repositories in the reply, the app deletes the reply.
- Moderators can reply on demand from a post's mod menu: **Repo Age: reply with repository ages**. This also works when automatic replies are off or the daily limit is reached.

## Install and set up

1. Install Repo Age from the Reddit App Directory on your community (you need full moderator permissions).
2. Open the app's settings for your community:

| Setting | Default | |
|---|---|---|
| Reply automatically to new text posts that link GitHub repositories | on | Off: only the mod-menu action replies. |
| Most automatic replies per day | 10 | 1 to 50. Mod-menu replies don't count. |

Numbers in a reply are as of the moment it was written (GitHub results are cached for up to a day). The reply is not updated later.

## Fetch Domains

The app requests the following domain:

- `api.github.com`: the public GitHub REST API. For each linked repository the app reads the repository's public metadata and two one-item pages of its public commit list, which give the oldest commit and the commit count. The only data sent there is the owner and repository name taken from the link in the post.

## Data

Stored in this community's app storage: for each post it replied to, the post ID, its reply's comment ID and the names of the repositories in the reply (30 days, so it never replies twice; the repository names are erased when the post is deleted or edited); a short lock while a post is handled (2 minutes); a daily reply counter (2 days); and public GitHub results for linked repositories without commit messages (up to a day). No usernames, post text or other personal data are stored, and logs contain only post IDs and outcomes.

- Privacy policy: https://github.com/yowmamasita/repo-age/blob/main/reddit/PRIVACY.md
- Terms: https://github.com/yowmamasita/repo-age/blob/main/reddit/TERMS.md
- Source: https://github.com/yowmamasita/repo-age (MIT), app in `reddit/`
- Questions, bugs and deletion requests: https://github.com/yowmamasita/repo-age/issues
