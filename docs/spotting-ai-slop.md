# Spotting AI slop in GitHub repositories

AI coding tools are good. They also made it nearly free to produce a repository that *looks* like years of careful work: a confident README, badges, benchmark tables, hundreds of features, thousands of commits. When nobody has understood, tested or used that code, it is slop, and it costs you time, breaks in production or carries a security hole nobody reviewed.

AI-written code is not the problem. Unreviewed, untested and overclaimed code is, whoever or whatever wrote it. This guide lists signals you can check in a few minutes. No single one proves anything; together they tell you how much trust a project has earned.

## 1. How old is it?

The question [Repo Age](../README.md) answers on every repository page. Compare the age with the claims:

- "Battle-tested", "production-ready", "used by thousands" on a project weeks old.
- A changelog with many releases, all within a few days.
- A history much older than the GitHub repository. Often this is innocent (moved from GitLab, open-sourced from an internal repo). Sometimes it is backdated. Look at the first commits: do they look like the start of a real project?

Young is not bad. Every good project was young once. Young and claiming maturity is the signal.

## 2. What does the history look like?

Open the commit list (Repo Age's badge links to the very first commit).

- **Pace.** Repo Age shows the average commits per day. A small team or one person rarely sustains dozens of meaningful commits a day for months. Agents can. That is fine if a human reviewed them; check whether they did.
- **Shape.** One huge "initial commit" with the whole project, then cosmetic commits, usually means the real history is elsewhere or never existed.
- **Messages.** Uniform, verbose, generated-sounding messages on every commit; or messages that describe changes the diff doesn't contain.
- **Reverts and churn.** Features added and removed again in a loop.

## 3. Does the code do what the README says?

- Pick one headline feature and find it in the code. Slop READMEs often describe features that are stubs, `TODO`s or missing.
- Benchmarks: is there a script that produces those numbers? Can you run it?
- Examples: do they use APIs that exist in the code (and in the dependencies)? Invented function names and imaginary package versions are a common tell.

## 4. Is it tested, and do the tests run?

- A `tests/` folder is not enough. Open a few tests: do they assert real behaviour, or only that a function exists or returns something?
- Does CI run them, and is it green on the latest commit? A green badge pointing at a workflow that doesn't run tests means nothing.

## 5. Are people involved?

- Issues: are they answered by someone who understands the code, or by a bot, or closed without reply?
- Pull requests from other people: reviewed and merged, or ignored?
- Contributors: one account with thousands of commits in weeks, plus no outside contributions, is typical of generated projects.
- Stars are cheap to buy. Stars rising much faster than issues, forks and real usage is a warning, not a credential.

## 6. Dependencies and security

- Packages that don't exist, or exist only because someone registered the name an AI tends to hallucinate ("slopsquatting").
- Install scripts that download and run code.
- Secrets, tokens or personal paths committed by accident.
- A `SECURITY.md` and a way to report problems privately.

## 7. Is the author honest about how it was made?

A project that says "built with AI, here is how we tested and reviewed it" has thought about the question. A project that hides it, or a README full of claims no one could have verified in the time the repository has existed, has not.

---

**Repo Age itself** was built with AI assistance. The [README](../README.md#how-this-project-was-built-and-what-keeps-it-from-being-slop) explains how it was tested and reviewed, so you can apply this list to it too. Suggestions for this guide are welcome: [open an issue](https://github.com/yowmamasita/repo-age/issues).
