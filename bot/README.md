# Repo Age Reddit bot

Replies to new self posts in an allowlist of subreddits whose body links GitHub repositories, with a small table of each repository's age (oldest commit, GitHub creation date). It uses the official Reddit OAuth API with its own bot account and the same lookup code as the extension.

**Off by default.** `enabled` in `config.json` stays `false` and `subreddits` stays empty until the account, the subreddits and a first real comment have been checked.

## Safety rules (enforced in `bot.mjs`)

- One run at a time (exclusive lock), at most one comment per run.
- Books the attempt, the daily count and the next allowed time (fsynced) before sending.
- Any error or unclear answer after a send halts the bot and DMs Ben on Discord; it never retries. A booking left by a crashed run halts the next run. `resume` refuses while any attempt is uncertain: settle it with `reconcile` or `resolve <postId> sent|not-sent` after looking at the post.
- Missing or corrupt state stops the bot (`init` creates it once). Strict config validation; `enabled` must be exactly `true`.
- Daily cap, per-subreddit cap, random 20–60 min gap, subreddit allowlist, `PAUSE` file in the state dir, Reddit rate-limit backoff, and a duplicate check against the account's own comments right before sending. PAUSE, caps and gap are checked again just before booking.
- Refuses to post without a Discord alert channel. Every comment and every halt is DMed to Ben; an alert that cannot be delivered halts the bot. Three failed reads in a row alert too.
- `reconcile` compares the log with the account's own comments of the last 7 days by comment id (duplicates, unlogged or missing comments) and halts on a mismatch. Run it hourly.
- `selftest` simulates a comment lost after sending and checks that it was booked before the send, the bot halted, Ben was told and resume is refused.

## Run

```bash
node bot/bot.mjs init            # once, creates the state file
node bot/bot.mjs selftest
node bot/bot.mjs run --dry-run   # prints the comment it would post, posts nothing
node bot/bot.mjs run             # at most one comment per run
node bot/bot.mjs reconcile
node bot/bot.mjs status | resume | resolve <postId> sent|not-sent
```

Environment: `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` (a "script" app of the bot account), `REDDIT_USERNAME`, `REDDIT_PASSWORD`, optional `GITHUB_TOKEN` (no scopes), `DISCORD_BOT_TOKEN` (or `~/.hermes/.env`), `DISCORD_USER_ID`. State lives in `~/.local/state/repo-age-bot/`.

Run `run` every 5 minutes and `reconcile` every hour from systemd user timers once it is enabled.
