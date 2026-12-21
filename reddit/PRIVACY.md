# Repo Age for Reddit: privacy policy

Last updated: 21 December 2026

The Repo Age Reddit app has no server of its own. It stores no Reddit usernames, post text, repository names or GitHub data.

**What it reads.** New and edited text posts in communities where moderators installed it, to find links to GitHub repositories, and the post's state (removed, locked, archived, deleted). To find its own replies on a post (before replying, and after a delete or edit), it lists the post's top-level comments and keeps only those written by the app; nothing from other people's comments is stored.

**What it sends.** For each linked repository, its owner and name (taken from the link in the post) to the public GitHub API at api.github.com. Owner names are GitHub account names and can be personal usernames. GitHub sees these requests as coming from Reddit's app platform. Nothing about the post's author or the community is sent. GitHub's answers are used for the reply and not stored.

**What it stores**, in Reddit's app storage for that community:

- the ID of each post it replied to, for 30 days, so it never replies twice
- for a post whose replies must be checked (after every reply for two hours, in case a reply shows up late, and after a delete or edit): its ID, whether it was deleted, when it was queued and when it was last tried. The hourly task removes the entry once the check succeeds and removes entries older than 30 days in any case; if the app is uninstalled or the task can't run, the storage goes with the app.
- a daily reply count, for 2 days

Logs contain post IDs and outcomes only.

**Deletion.** When a post is deleted or removed, the app deletes its reply. When a post is edited so it no longer links a repository the reply describes, the app deletes the reply. If Reddit can't confirm the deletion within 30 days, the app stops trying; moderators can always remove the reply on Reddit. Everything stored expires within the times above, and uninstalling the app removes its storage for that community.

Contact: https://github.com/yowmamasita/repo-age/issues
