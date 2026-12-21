# Repo Age for Reddit

A moderator tool that replies to new text posts linking GitHub repositories with how old each repository is: the date of its oldest commit, when it was created on GitHub, and its commit count.

Why: AI tools made it easy to publish a repository that looks mature in a day. Age is one quick, factual signal for readers deciding how much to trust a project. It is not a verdict, and the reply says so.

## What it does

- After Reddit has accepted a new **text post**, the app looks for links to up to three GitHub repositories in the body (link destinations and bare URLs whose host is github.com, not link labels or text inside code) and replies once with a small table: oldest commit date, age, date the repository was created on GitHub, commit count. The reply contains no links except to those repositories.
- It ignores link posts, crossposts, galleries, polls, removed, locked or archived posts, and posts older than 29 days. It reads the post again right before replying, describes only repositories the post still links, and never replies twice to the same post.
- If the post is deleted or removed, the app deletes its reply. If the post is edited so it no longer links a repository the reply describes, the app deletes the reply. When Reddit can't confirm a change right away, or sending a reply timed out, an hourly task checks again (for up to 30 days).
- Replies link each repository the way the post linked it, and say so when GitHub reports that it was renamed.
- Moderators can reply on demand from a post's mod menu: **Repo Age: reply with repository ages**. This also works when automatic replies are off or the daily limit is reached.

## Install and set up

1. Install Repo Age from the Reddit App Directory on your community (you need full moderator permissions).
2. Open the app's settings for your community:

| Setting                                                             | Default |                                        |
| ------------------------------------------------------------------- | ------- | -------------------------------------- |
| Reply automatically to new text posts that link GitHub repositories | on      | Off: only the mod-menu action replies. |
| Most automatic replies per day                                      | 10      | 1 to 50. Mod-menu replies don't count. |

Numbers in a reply are as of the moment it was written; the reply is not updated later.

## Fetch Domains

The app requests the following domain:

- `api.github.com`: the public GitHub REST API. For each linked repository the app reads the repository's public metadata and two one-item pages of its public commit list, which give the oldest commit and the commit count. The only data sent there is the owner and repository name taken from the link in the post.

## Data

The app keeps almost nothing. In this community's app storage it keeps the ID of each post it replied to (30 days, so it never replies twice), for posts whose replies still need checking (each new reply for two hours, and after a delete or an edit) the post ID with when it was queued and last tried (until the check succeeds, at most 30 days), and a daily reply count (2 days). It stores no usernames, no post text, no repository names and no GitHub results: to clean up, it lists the post's top-level comments and acts only on its own. Logs contain only post IDs and outcomes.

- Privacy policy: https://github.com/yowmamasita/repo-age/blob/main/reddit/PRIVACY.md
- Terms: https://github.com/yowmamasita/repo-age/blob/main/reddit/TERMS.md
- Source: https://github.com/yowmamasita/repo-age (MIT), app in `reddit/`
- Questions and bugs: https://github.com/yowmamasita/repo-age/issues
