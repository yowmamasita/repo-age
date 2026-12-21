# Spotting AI slop in GitHub repositories

AI coding tools are good. They also made it cheap to produce a repository that *looks* like years of careful work: a confident README, badges, benchmark tables, many features, thousands of commits. When nobody has understood, tested or used that code, it is slop, and it can cost you time, break in production or carry a security hole nobody reviewed.

AI-written code is not the problem. Unreviewed, untested and overclaimed code is, whoever or whatever wrote it. This guide lists things you can check in a few minutes. Each one has innocent explanations, listed with it. No single signal proves anything about a project or its authors; together they help you decide how much to rely on it, and where to look closer.

## 1. How old is it?

The question [Repo Age](../README.md) answers on every repository page: how far back the visible history goes. Compare it with the claims:

- "Battle-tested", "production-ready", "used by thousands" on a history a few weeks long. (The project may have lived elsewhere before; the README or the first commits usually say so.)
- A changelog with many releases, all within a few days.
- A history much older than the GitHub repository. Usually innocent: moved from another host, or open-sourced from an internal repository. Commit dates can also be set by hand, so look at the first commits too.

Young is not bad. Every good project was young once. A young history next to claims of long use is a reason to check those claims.

## 2. What does the history look like?

Open the commit list (Repo Age's badge links to the very first commit).

- **Pace.** Repo Age shows the average commits per day. Compare it with the number of people behind the project: the Linux kernel averages about 190 a day with thousands of contributors, while a single account committing dozens of times a day for months is unusual. Agents can do that; it is fine when a person reviewed the work, so look for signs that someone did (review comments, discussion in issues and pull requests).
- **Shape.** One large first commit holding the whole project, followed only by small edits: the public history begins with the project already written, so it can't show how the code came about. Common when a project is open-sourced from elsewhere; worth knowing either way.
- **Messages.** Commit messages that describe changes the diff doesn't contain.
- **Churn.** The same features added and removed repeatedly.

## 3. Does the code do what the README says?

- Pick one headline feature and find it in the code. Is it implemented, or a stub or `TODO`?
- Benchmarks: is there a script that produces those numbers? Can you run it?
- Examples: do they call functions that exist in the code and package versions that exist in the registry? Invented names are a known failure of generated code.

## 4. Is it tested, and do the tests run?

- A `tests/` folder is not enough. Open a few tests: do they assert real behaviour, or only that a function exists or returns something?
- Does CI run them, and is it green on the latest commit? A green badge pointing at a workflow that doesn't run tests means nothing.

## 5. Are people involved?

- Issues: are they answered by someone who understands the code, or by a bot, or closed without reply?
- Pull requests from other people: reviewed and merged, or ignored?
- Contributors: a single account and no outside contributions is normal for a new or personal project. The public history then shows no review by others; any review that happened elsewhere isn't visible.
- Stars measure attention, not quality, and they can be bought. Many stars with few issues, forks or dependents tells you little either way.

## 6. Dependencies and security

- Packages that don't exist, or exist only because someone registered the name an AI tends to hallucinate ("slopsquatting").
- Install scripts that download and run code.
- Secrets, tokens or personal paths committed by accident.
- A `SECURITY.md` and a way to report problems privately.

## 7. Does the project say how it was made and checked?

Some projects state how they were built and tested, AI tools included. That makes the claims easier to check. Absence of such a note proves nothing; claims that couldn't have been verified in the time the history covers are worth asking about.

---

**Repo Age itself** was built with AI assistance. The [README](../README.md#how-this-project-was-built-and-what-keeps-it-from-being-slop) explains how it was tested and reviewed, so you can apply this list to it too. Suggestions for this guide are welcome: [open an issue](https://github.com/yowmamasita/repo-age/issues).
