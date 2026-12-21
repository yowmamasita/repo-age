# Repo Age Reddit bot

Replies to new self posts in an allowlist of subreddits whose body links GitHub repositories, with a small table of each repository's age (oldest commit, GitHub creation date). It uses the official Reddit OAuth API with its own bot account and the same lookup code as the extension.

**Off by default.** `enabled` in `config.json` stays `false` and `subreddits` stays empty until the account, the subreddits and a first real comment have been checked.

## Safety rules (enforced in `bot.mjs`)

- Books the attempt, the daily count and the next allowed time before sending.
- Any error after a send went out halts the bot and DMs Ben on Discord; it never retries. `resume` clears a halt.
- Daily cap, per-subreddit cap, random 20–60 min gap, subreddit allowlist, `PAUSE` file in the state dir, and a duplicate check (does the bot already have a top-level comment on the post?) right before sending.
- Every comment and every halt is DMed to Ben. Three failed reads in a row too.
- `reconcile` compares the log with the account's own comments and halts on a mismatch. Run it on a timer.
- `selftest` simulates a comment lost after sending and checks that it was booked, the bot halted and Ben was told.

## Run

```bash
node bot/bot.mjs selftest
node bot/bot.mjs run --dry-run   # prints the comment it would post, posts nothing
node bot/bot.mjs run             # at most one comment per run
node bot/bot.mjs reconcile
node bot/bot.mjs status | resume
```

Environment: `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` (a "script" app of the bot account), `REDDIT_USERNAME`, `REDDIT_PASSWORD`, optional `GITHUB_TOKEN` (no scopes), `DISCORD_BOT_TOKEN` (or `~/.hermes/.env`), `DISCORD_USER_ID`. State lives in `~/.local/state/repo-age-bot/`.

Run `run` every 5 minutes and `reconcile` every hour from systemd user timers once it is enabled.
