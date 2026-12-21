// What the app does, without the Devvit runtime: find GitHub repositories linked in a post body, look them up,
// reply once, and clean up when the post goes away. Everything outside (Redis, Reddit, GitHub, settings, clock)
// comes in through `Deps`.
import RepoAge, {type RepoData} from './vendor/core.cjs'

export type Post = {
  id: string
  isSelf: boolean
  selftext: string
  createdAt: number // ms since epoch
  authorName?: string | undefined
  removed?: boolean | undefined
  locked?: boolean | undefined
  archived?: boolean | undefined
}

export type Reply = {commentId: string; repos: string[]}

export type Deps = {
  /** SET key value NX with expiry; true when this call created the key. */
  claim(key: string, seconds: number): Promise<boolean>
  release(key: string): Promise<void>
  getValue(key: string): Promise<string | undefined>
  setValue(key: string, value: string, seconds: number): Promise<void>
  /** Counter that expires after `seconds` (created atomically with its expiry). */
  bump(key: string, seconds: number): Promise<number>
  peekCount(key: string): Promise<number>
  lookup(owner: string, repo: string): Promise<RepoData>
  /** Re-reads the post right before commenting (removed, locked, deleted in the meantime). */
  recheck(postId: string): Promise<Post | undefined>
  comment(postId: string, text: string): Promise<{id: string}>
  deleteComment(commentId: string): Promise<void>
  appName: string
  autoReply: boolean
  dailyCap: number
  now(): number
  log(msg: string): void
}

const DAY = 86400
/** How long the app remembers a post it replied to. Older posts are never answered, so it can't reply twice. */
export const MEMORY_DAYS = 30
const LOOKUP_BUDGET_MS = 20000 // Devvit allows 30 s per request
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

function repoFromUrl(raw: string): RepoRef | null {
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }
  if (!['github.com', 'www.github.com'].includes(u.hostname.toLowerCase()))
    return null
  const [owner = '', rawRepo = ''] = u.pathname.split('/').filter(Boolean)
  const repo = rawRepo.replace(/\.git$/i, '').replace(/[.]+$/, '')
  if (
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) ||
    !/^[A-Za-z0-9._-]{1,100}$/.test(repo)
  )
    return null
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return null
  return {owner, repo}
}

/**
 * GitHub repositories the post links to: markdown link destinations and bare URLs outside code, whose host is
 * exactly github.com or www.github.com. Link labels, code blocks and inline code are ignored.
 */
export function extractRepos(text: string, max = 3): RepoRef[] {
  const prose = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/^(?: {4}|\t).*$/gm, ' ')
    .replace(/`[^`\n]*`/g, ' ')
  const urls: string[] = []
  // Markdown links: keep the destination, drop the label.
  const withoutLinks = prose.replace(
    /\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g,
    (_m, dest: string) => {
      urls.push(dest)
      return ' '
    },
  )
  for (const m of withoutLinks.matchAll(
    /(?:^|[\s(<])((?:https?:\/\/)?(?:www\.)?github\.com\/[^\s)<>\]]+)/gi,
  )) {
    if (m[1]) urls.push(m[1])
  }
  const out: RepoRef[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const ref = repoFromUrl(raw.replace(/[.,;:!?'"]+$/, ''))
    if (!ref) continue
    const key = `${ref.owner}/${ref.repo}`.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
    if (out.length >= max) break
  }
  return out
}

const ymd = (d: string | number | Date): string =>
  new Date(d).toISOString().slice(0, 10)
const esc = (s: string): string =>
  s.replace(/([\\`*_{}[\]()#+!|<>~^])/g, '\\$1')

/** The reply: a small table, then a plain note on what the numbers mean. No links except the repositories. */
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
    "I'm an app this community's moderators installed. Age is one signal, not a verdict: commit dates are set by whoever made the commit, and a project's history may have started elsewhere.",
  )
  return lines.join('\n')
}

/** Why a post can't be answered, or null. */
function ineligible(post: Post, deps: Deps): string | null {
  if (!post.id.startsWith('t3_')) return 'not a post'
  if (!post.isSelf) return 'not a text post'
  if (post.removed || post.locked || post.archived)
    return 'removed, locked or archived'
  if (
    post.authorName &&
    post.authorName.toLowerCase() === deps.appName.toLowerCase()
  )
    return 'own post'
  if (
    !(post.createdAt > 0) ||
    deps.now() - post.createdAt > (MEMORY_DAYS - 1) * DAY * 1000
  )
    return 'too old'
  return null
}

async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms)
  })
  try {
    return await Promise.race([p, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Handles one post. Delivery is at-least-once, so the post is claimed atomically for the duration of the work,
 * and the reply is booked (remembered for MEMORY_DAYS) before the comment is sent. A failed comment is never
 * retried: a retry could post twice. If nothing was sent, the claim is released so a moderator can still reply.
 */
export async function handlePost(
  post: Post,
  deps: Deps,
  {manual = false} = {},
): Promise<string> {
  if (!manual && !deps.autoReply) return 'automatic replies are off'
  const reason = ineligible(post, deps)
  if (reason) return reason
  const refs = extractRepos(post.selftext)
  if (!refs.length) return 'no GitHub repositories linked'

  if (await deps.getValue(`reply:${post.id}`)) return 'already handled'
  if (!(await deps.claim(`claim:${post.id}`, 120)))
    return 'already being handled'
  const done = async (outcome: string): Promise<string> => {
    await deps.release(`claim:${post.id}`)
    return outcome
  }

  const dayKey = `count:${ymd(deps.now())}`
  if (!manual && (await deps.peekCount(dayKey)) >= deps.dailyCap)
    return done(`daily cap of ${deps.dailyCap} reached`)

  const rows: {ref: RepoRef; data: RepoData}[] = []
  const deadline = deps.now() + LOOKUP_BUDGET_MS
  for (const ref of refs) {
    const left = deadline - deps.now()
    if (left <= 0) break
    try {
      rows.push({
        ref,
        data: await withDeadline(deps.lookup(ref.owner, ref.repo), left),
      })
    } catch {
      deps.log(`post ${post.id}: a lookup failed`)
    }
  }
  if (!rows.length) return done('no repository could be looked up')

  // Re-read the post: it may have been removed, locked or deleted while we looked things up.
  const fresh = await deps.recheck(post.id)
  const stale = fresh
    ? ineligible({...fresh, authorName: post.authorName}, deps)
    : 'deleted'
  if (stale) return done(stale)

  // Book the reply before sending: from here on this post is never answered again.
  const repos = rows.map(r => `${r.ref.owner}/${r.ref.repo}`)
  await deps.setValue(
    `reply:${post.id}`,
    JSON.stringify({commentId: '', repos} satisfies Reply),
    MEMORY_DAYS * DAY,
  )
  if (!manual) await deps.bump(dayKey, 2 * DAY)
  try {
    const c = await deps.comment(
      post.id,
      formatComment(rows, new Date(deps.now())),
    )
    await deps.setValue(
      `reply:${post.id}`,
      JSON.stringify({commentId: c.id, repos} satisfies Reply),
      MEMORY_DAYS * DAY,
    )
    return done(`replied ${c.id}`)
  } catch {
    deps.log(`post ${post.id}: comment failed (not retried)`)
    return done('comment failed')
  }
}

/** The post was deleted: delete our reply and forget it. */
export async function handleDelete(
  postId: string,
  deps: Deps,
): Promise<string> {
  const raw = await deps.getValue(`reply:${postId}`)
  if (!raw) return 'nothing to clean up'
  const reply = parseReply(raw)
  if (reply?.commentId) await deps.deleteComment(reply.commentId)
  // Keep a marker without any repository names so the post is still never answered again.
  await deps.setValue(
    `reply:${postId}`,
    JSON.stringify({commentId: '', repos: []} satisfies Reply),
    MEMORY_DAYS * DAY,
  )
  return reply?.commentId ? 'reply deleted' : 'forgot it'
}

/** The post was edited: if it no longer links the repositories we described, delete our reply. */
export async function handleEdit(post: Post, deps: Deps): Promise<string> {
  const raw = await deps.getValue(`reply:${post.id}`)
  const reply = raw ? parseReply(raw) : null
  if (!reply?.commentId) return 'nothing to update'
  const now = new Set(
    extractRepos(post.selftext, 10).map(r =>
      `${r.owner}/${r.repo}`.toLowerCase(),
    ),
  )
  if (reply.repos.every(r => now.has(r.toLowerCase()))) return 'still accurate'
  await deps.deleteComment(reply.commentId)
  await deps.setValue(
    `reply:${post.id}`,
    JSON.stringify({commentId: '', repos: []} satisfies Reply),
    MEMORY_DAYS * DAY,
  )
  return 'reply deleted after edit'
}

function parseReply(raw: string): Reply | null {
  try {
    const r = JSON.parse(raw) as Reply
    return typeof r.commentId === 'string' && Array.isArray(r.repos) ? r : null
  } catch {
    return null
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
