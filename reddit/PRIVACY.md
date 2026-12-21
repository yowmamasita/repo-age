# Repo Age for Reddit: privacy policy

Last updated: 21 December 2026

The Repo Age Reddit app has no server of its own. It stores no Reddit usernames and no post text.

**What it reads.** The body of new and edited text posts in communities where moderators installed it, only to find links to GitHub repositories, and the post's state (removed, locked, archived, deleted) right before replying.

**What it sends.** For each linked repository, its owner and name (taken from the link in the post) to the public GitHub API at api.github.com. Owner names are GitHub account names and can be personal usernames. GitHub sees these requests as coming from Reddit's app platform. Nothing about the post's author or the community is sent.

**What it stores**, in Reddit's app storage for that community:

- for each post it replied to: the post ID, the ID of its reply and the names of the repositories in the reply, for 30 days so it never replies twice; the names are erased when the post is deleted or edited to drop them
- for each post it replied to: the post ID and the ID of its reply alone, for 400 days, so deleting the post later still removes the reply
- while a reply is waiting to be deleted (for example when Reddit is briefly unavailable): the post ID and the reply's ID, until the deletion succeeds; an hourly task retries it
- for each post it looked at: the names of the linked repositories, for 1 day, so deleting the post also removes their cached GitHub results; names an edit removes are dropped right away
- a deletion marker per deleted post (2 days) and a daily reply count (2 days)
- public GitHub results for linked repositories (owner and repository name, default branch, dates, commit count; no commit messages) for up to a day; failed lookups are not stored

Logs contain post IDs and outcomes only.

**Deletion.** When a post is deleted within 400 days of the reply, the app deletes its reply and the repository names and cached results that came from that post. After 400 days the app no longer knows which comment was its reply; a moderator or the post's author can still remove it on Reddit. Everything stored expires within the times above, and uninstalling the app removes its storage for that community. To ask for deletion sooner, open an issue at https://github.com/yowmamasita/repo-age/issues (without personal details) and it will be handled within a week.

Contact: https://github.com/yowmamasita/repo-age/issues
