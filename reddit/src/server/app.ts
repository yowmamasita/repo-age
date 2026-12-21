// What the app does, without the Devvit runtime: find GitHub repositories linked in a post body, look them up,
// and reply once. Everything outside (Redis, Reddit, GitHub, settings, clock) comes in through `Deps`.
import RepoAge, {type RepoData} from './vendor/core.cjs'

export type Post = {
  id: string
  isSelf: boolean
  selftext: string
  authorName?: string | undefined
  spam?: boolean | undefined
  deleted?: boolean | undefined
}

export type Deps = {
  /** Atomic counter (Redis INCRBY). */
  incr(key: string): Promise<number>
  expire(key: string, seconds: number): Promise<void>
  setValue(key: string, value: string, seconds: number): Promise<void>
  lookup(owner: string, repo: string): Promise<RepoData>
  comment(postId: string, text: string): Promise<{id: string}>
  appName: string
  autoReply: boolean
  dailyCap: number
  now(): number
  log(msg: string): void
}

const DAY = 86400
const RESERVED_OWNERS = new Set([
  'about',
  'apps',
  'blog',
  'collections',
  'contact',
  'enterprise',
  'events',
  'explore',
  'features',
  'issues',
  'login',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'search',
  'security',
  'settings',
  'site',
  'sponsors',
  'topics',
  'trending',
  'users',
  'join',
  'codespaces',
  'copilot',
])

export type RepoRef = {owner: string; repo: string}

/** GitHub repositories linked in a text (exact host github.com or www.github.com), in order, without duplicates. */
export function extractRepos(text: string, max = 3): RepoRef[] {
  const out: RepoRef[] = []
  const seen = new Set<string>()
  const re =
    /(?<![\w.@/-])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})/g
  for (const m of String(text || '').matchAll(re)) {
    const owner = m[1] ?? ''
    const repo = (m[2] ?? '').replace(/\.git$/i, '').replace(/[.]+$/, '')
    if (!repo || RESERVED_OWNERS.has(owner.toLowerCase())) continue
    const key = `${owner}/${repo}`.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({owner, repo})
    if (out.length >= max) break
  }
  return out
}

const ymd = (d: string | number | Date): string =>
  new Date(d).toISOString().slice(0, 10)
const esc = (s: string): string =>
  s.replace(/([\\`*_{}[\]()#+!|<>~^])/g, '\\$1')

/** The reply: a small table, then a plain note on what the numbers mean. */
export function formatComment(
  rows: {ref: RepoRef; data: RepoData}[],
  now = new Date(),
): string {
  const lines = [
    'Repository age, from the oldest commit on the default branch:',
    '',
    '| Repository | Oldest commit | Age | On GitHub since | Commits |',
    '|---|---|---|---|---|',
  ]
  for (const {ref, data} of rows) {
    const full = data.fullName || `${ref.owner}/${ref.repo}`
    const name = `[${esc(full)}](https://github.com/${full})`
    const since = data.createdAt ? ymd(data.createdAt) : 'unknown'
    const commits = data.commitCount
      ? data.commitCount.toLocaleString('en-US')
      : '–'
    if (data.firstCommit) {
      const older =
        data.createdAt &&
        new Date(data.createdAt).getTime() -
          new Date(data.firstCommit.date).getTime() >
          30 * DAY * 1000
      lines.push(
        `| ${name} | ${ymd(data.firstCommit.date)} | ${RepoAge.formatAge(data.firstCommit.date, now)} | ${since}${older ? ' (history is older)' : ''} | ${commits} |`,
      )
    } else if (data.incomplete) {
      const age = data.createdAt
        ? `${RepoAge.formatAge(data.createdAt, now)} on GitHub`
        : 'unknown'
      lines.push(`| ${name} | not available | ${age} | ${since} | ${commits} |`)
    } else {
      lines.push(`| ${name} | no commits yet | – | ${since} | – |`)
    }
  }
  lines.push(
    '',
    "I'm an app this community's moderators installed. Age is one signal, not a verdict: commit dates are set by whoever made the commit, and a project's history may have started elsewhere. [How it works](https://github.com/yowmamasita/repo-age)",
  )
  return lines.join('\n')
}

/**
 * Handles one post. Delivery is at-least-once, so the post is claimed atomically before anything is sent,
 * and a failed comment is logged, never retried: a retry could post twice.
 * Returns a short outcome for logs and the mod-menu toast.
 */
export async function handlePost(
  post: Post,
  deps: Deps,
  {manual = false} = {},
): Promise<string> {
  if (!post.id.startsWith('t3_')) return 'not a post'
  if (!manual && !deps.autoReply) return 'automatic replies are off'
  if (!post.isSelf) return 'not a text post'
  if (post.spam || post.deleted) return 'removed or spam'
  if (
    post.authorName &&
    post.authorName.toLowerCase() === deps.appName.toLowerCase()
  )
    return 'own post'
  const refs = extractRepos(post.selftext)
  if (!refs.length) return 'no GitHub repositories linked'

  // Claim the post: only the first delivery (or menu press) gets 1.
  const claim = await deps.incr(`claim:${post.id}`)
  if (claim === 1) await deps.expire(`claim:${post.id}`, 30 * DAY)
  if (claim !== 1) return 'already handled'

  if (!manual) {
    const day = ymd(deps.now())
    const count = await deps.incr(`count:${day}`)
    if (count === 1) await deps.expire(`count:${day}`, 2 * DAY)
    if (count > deps.dailyCap) return `daily cap of ${deps.dailyCap} reached`
  }

  const rows: {ref: RepoRef; data: RepoData}[] = []
  for (const ref of refs) {
    try {
      rows.push({ref, data: await deps.lookup(ref.owner, ref.repo)})
    } catch (err) {
      deps.log(
        `lookup ${ref.owner}/${ref.repo} failed: ${err instanceof Error ? err.message : err}`,
      )
    }
  }
  if (!rows.length) return 'no repository could be looked up'

  try {
    const c = await deps.comment(
      post.id,
      formatComment(rows, new Date(deps.now())),
    )
    await deps.setValue(`comment:${post.id}`, c.id, 30 * DAY)
    return `replied ${c.id}`
  } catch (err) {
    // The claim stays: an uncertain send is never repeated.
    deps.log(
      `comment on ${post.id} failed (not retried): ${err instanceof Error ? err.message : err}`,
    )
    return 'comment failed'
  }
}

/** Mod setting validation: daily cap 1–50. */
export function validateCap(value: unknown): string | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 50
    ? undefined
    : 'Enter a whole number from 1 to 50.'
}
