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
  /** SET key value NX with expiry; true only when this call created the key. */
  reserve(key: string, value: string, seconds: number): Promise<boolean>
  deleteKey(key: string): Promise<void>
  getValue(key: string): Promise<string | undefined>
  setValue(key: string, value: string, seconds: number): Promise<void>
  /** Atomic counter created with its expiry; unbump gives a reservation back. */
  bump(key: string, seconds: number): Promise<number>
  unbump(key: string): Promise<void>
  lookup(owner: string, repo: string): Promise<RepoData>
  /** Drops the cached GitHub result for a repository (used when the post it came from is deleted). */
  forgetRepo(ref: RepoRef): Promise<void>
  /** Re-reads the post right before commenting (removed, locked, edited, deleted in the meantime). */
  recheck(postId: string): Promise<Post | undefined>
  comment(postId: string, text: string): Promise<{id: string}>
  /** Deletes a reply; resolves when it is gone (already gone counts), throws when it may still be there. */
  deleteComment(commentId: string): Promise<void>
  appName: string
  autoReply: boolean
  dailyCap: number
  now(): number
  log(msg: string): void
}

const DAY = 86400
/** How long the app remembers which repositories it described for a post. Older posts are never answered. */
export const MEMORY_DAYS = 30
/** How long it remembers which comment answered which post (IDs only), so a later deletion still removes it. */
export const CLEANUP_DAYS = 400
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

/** Removes code from Reddit markdown: fenced blocks (closed or running to the end), indented blocks, inline code. */
function stripCode(text: string): string {
  return text
    .replace(
      /(^|\n)[ ]{0,3}(`{3,}|~{3,})[\s\S]*?(\n[ ]{0,3}\2[`~]*[ \t]*(?=\n|$)|$)/g,
      '$1 ',
    )
    .replace(/^(?: {4}|\t).*$/gm, ' ')
    .replace(/(`+)[\s\S]*?\1/g, ' ')
}

/**
 * GitHub repositories the post links to: inline link destinations, reference link definitions and bare URLs,
 * outside code, whose host is exactly github.com or www.github.com. Link labels never count.
 */
export function extractRepos(text: string, max = 3): RepoRef[] {
  const prose = stripCode(String(text || ''))
  const urls: string[] = []
  let rest = prose.replace(
    /^[ ]{0,3}\[[^\]]+\]:[ \t]*<?([^\s>]+)>?.*$/gm,
    (_m, dest: string) => {
      urls.push(dest) // reference definition: [ref]: https://...
      return ' '
    },
  )
  rest = rest.replace(
    /\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/g,
    (_m, dest: string) => {
      urls.push(dest) // inline link: keep the destination, drop the label
      return ' '
    },
  )
  rest = rest.replace(/\[[^\]]*\]/g, ' ') // remaining labels, e.g. [label][ref]
  for (const m of rest.matchAll(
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

const lower = (r: RepoRef): string => `${r.owner}/${r.repo}`.toLowerCase()
const replyKey = (id: string): string => `reply:${id}`

/**
 * Handles one post. Delivery is at-least-once and several can run at once, so the reply is reserved atomically
 * (SET NX) before the comment is sent and is never sent twice; a failed comment is not retried. Until that
 * reservation nothing is final: capped, failed or changed posts can still be answered later from the mod menu.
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
  if (await deps.getValue(replyKey(post.id))) return 'already handled'
  if (await deps.getValue(`deleted:${post.id}`)) return 'deleted'

  // Remember what was looked up for a day, so deleting the post also drops these cached results.
  await deps.setValue(`looked:${post.id}`, JSON.stringify(refs.map(lower)), DAY)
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
  if (!rows.length) return 'no repository could be looked up'

  // Re-read the post: it may have been removed, locked, edited or deleted while we looked things up.
  const fresh = await deps.recheck(post.id)
  const stale = fresh
    ? ineligible({...fresh, authorName: post.authorName}, deps)
    : 'deleted'
  if (stale) return stale
  const stillLinked = new Set(
    extractRepos(fresh?.selftext ?? '', 10).map(lower),
  )
  const keep = rows.filter(r => stillLinked.has(lower(r.ref)))
  if (!keep.length) return 'links removed by an edit'

  // Daily cap: reserve a slot atomically; give it back if anything below stops the reply.
  const dayKey = `count:${ymd(deps.now())}`
  if (!manual) {
    if ((await deps.bump(dayKey, 2 * DAY)) > deps.dailyCap) {
      await deps.unbump(dayKey)
      return `daily cap of ${deps.dailyCap} reached`
    }
  }
  const repos = keep.map(r => `${r.ref.owner}/${r.ref.repo}`)
  const pending = JSON.stringify({commentId: '', repos} satisfies Reply)
  if (!(await deps.reserve(replyKey(post.id), pending, MEMORY_DAYS * DAY))) {
    if (!manual) await deps.unbump(dayKey)
    return 'already handled'
  }

  let commentId: string
  try {
    commentId = (
      await deps.comment(post.id, formatComment(keep, new Date(deps.now())))
    ).id
  } catch {
    deps.log(`post ${post.id}: comment failed (not retried)`)
    return 'comment failed'
  }
  await persist(deps, async () => {
    await deps.setValue(
      replyKey(post.id),
      JSON.stringify({commentId, repos} satisfies Reply),
      MEMORY_DAYS * DAY,
    )
    await deps.setValue(`map:${post.id}`, commentId, CLEANUP_DAYS * DAY)
  })
  // Deleted while we were commenting: take the reply down again.
  if (await deps.getValue(`deleted:${post.id}`)) {
    await handleDelete(post.id, deps)
    return 'post was deleted meanwhile; reply removed'
  }
  return `replied ${commentId}`
}

/** Writes that must not be lost after a comment went out: tried three times, then logged. */
async function persist(deps: Deps, write: () => Promise<void>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    try {
      await write()
      return
    } catch {
      deps.log('saving the reply record failed; trying again')
    }
  }
  deps.log('saving the reply record failed three times')
}

/**
 * The post was deleted. Marks it first (so a reply still in flight removes itself), erases the repository names
 * and their cached GitHub results, then deletes the reply. Throws if the reply may still be there, so Reddit
 * delivers the event again; every step is safe to repeat.
 */
export async function handleDelete(
  postId: string,
  deps: Deps,
): Promise<string> {
  await deps.setValue(`deleted:${postId}`, '1', 2 * DAY)
  const reply = parseReply((await deps.getValue(replyKey(postId))) ?? '')
  const looked = parseList((await deps.getValue(`looked:${postId}`)) ?? '')
  for (const name of new Set(
    [...(reply?.repos ?? []), ...looked].map(n => n.toLowerCase()),
  )) {
    const [owner = '', repo = ''] = name.split('/')
    await deps.forgetRepo({owner, repo})
  }
  await deps.deleteKey(`looked:${postId}`)
  const commentId =
    reply?.commentId || (await deps.getValue(`map:${postId}`)) || ''
  if (reply)
    await deps.setValue(
      replyKey(postId),
      JSON.stringify({commentId, repos: []} satisfies Reply),
      MEMORY_DAYS * DAY,
    )
  if (!commentId) return reply ? 'forgot it' : 'nothing to clean up'
  await deps.deleteComment(commentId)
  await deps.deleteKey(`map:${postId}`)
  return 'reply deleted'
}

/** The post was edited: if it no longer links every repository the reply describes, delete the reply. */
export async function handleEdit(post: Post, deps: Deps): Promise<string> {
  const reply = parseReply((await deps.getValue(replyKey(post.id))) ?? '')
  if (!reply?.commentId || !reply.repos.length) return 'nothing to update'
  const linked = new Set(extractRepos(post.selftext, 10).map(lower))
  if (reply.repos.every(r => linked.has(r.toLowerCase())))
    return 'still accurate'
  await deps.setValue(
    replyKey(post.id),
    JSON.stringify({commentId: reply.commentId, repos: []} satisfies Reply),
    MEMORY_DAYS * DAY,
  )
  await deps.deleteComment(reply.commentId)
  await deps.deleteKey(`map:${post.id}`)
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

function parseList(raw: string): string[] {
  try {
    const l = JSON.parse(raw)
    return Array.isArray(l)
      ? l.filter((x): x is string => typeof x === 'string')
      : []
  } catch {
    return []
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
