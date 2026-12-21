# Repo Age for Reddit: privacy policy

Last updated: 21 December 2026

The Repo Age Reddit app has no server of its own and stores no usernames, post text or other personal data.

**What it reads.** The body of new text posts in communities where moderators installed it, only to find links to GitHub repositories, and the post's state (removed, locked, archived, deleted) right before replying.

**What it sends.** For each linked repository, its owner and name (taken from the link in the post) to the public GitHub API at api.github.com. GitHub sees these requests as coming from Reddit's app platform. Nothing about the post's author or the community is sent.

**What it stores**, in Reddit's app storage for that community:

- for each post it replied to: the post ID, the ID of its reply and the names of the repositories in the reply, for 30 days so it never replies twice; the repository names are erased when the post is deleted or edited to drop them
- a lock while a post is being handled (2 minutes) and a daily reply count (2 days)
- public GitHub results for linked repositories (owner and repository name, dates, commit count; no commit messages) for up to a day

Logs contain post IDs and outcomes only.

**Deletion.** When a post is deleted the app deletes its reply. Everything stored expires within the times above, and uninstalling the app removes its storage for that community. To ask for deletion sooner, open an issue at https://github.com/yowmamasita/repo-age/issues (without personal details) and it will be handled within a week.

Contact: https://github.com/yowmamasita/repo-age/issues
