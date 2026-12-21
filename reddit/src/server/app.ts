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

export type ReadResult =
  | {status: 'ok'; post: Post}
  | {status: 'gone'}
  | {status: 'error'}
export type AppComment = {id: string; body: string; createdAt: number}
/** A queued check: when it was first queued, whether the post was deleted/removed, until when it must stay
 * queued (an uncertain send may still appear), a generation that changes on every re-queue, last attempt. */
export type Check = {
  since: number
  deleted: boolean
  holdUntil: number
  gen: string
  tried: number
}

export type Deps = {
  /** SET key value NX with expiry; true only when this call created the key. */
  reserve(key: string, value: string, seconds: number): Promise<boolean>
  getValue(key: string): Promise<string | undefined>
  setValue(key: string, value: string, seconds: number): Promise<void>
  /** Atomic counter created with its expiry; unbump gives a reservation back. */
  bump(key: string, seconds: number): Promise<number>
  unbump(key: string): Promise<void>
  /** Looks a repository up on GitHub (nothing is cached); the signal aborts it at the time budget. */
  lookup(owner: string, repo: string, signal: AbortSignal): Promise<RepoData>
  /** Reads the post from Reddit: 'gone' only when Reddit confirms it was deleted; 'error' when unsure. */
  readPost(postId: string): Promise<ReadResult>
  /** The app's own top-level comments on a post, read from Reddit; `complete` is false when the listing was
   * cut short. Throws when they can't be listed. */
  appComments(
    postId: string,
  ): Promise<{comments: AppComment[]; complete: boolean}>
  comment(postId: string, text: string): Promise<{id: string}>
  /** Deletes one of the app's comments; throws when it may still be there. */
  deleteComment(commentId: string): Promise<void>
  /** Queues (or re-queues, merging flags and keeping the first `since`) a check; returns its generation. */
  queueCheck(
    postId: string,
    opts?: {deleted?: boolean; holdUntil?: number},
  ): Promise<string>
  getCheck(postId: string): Promise<Check | undefined>
  /** Removes the check only if it is still generation `gen` (atomic); a newer re-queue survives. */
  finishCheck(postId: string, gen: string): Promise<void>
  dropCheck(postId: string): Promise<void>
  markTried(postId: string): Promise<void>
  pendingChecks(): Promise<Record<string, Check>>
  appName: string
  autoReply: boolean
  dailyCap: number
  now(): number
  log(msg: string): void
}

const DAY = 86400
/** Posts older than this are never answered, and the marker that prevents a second reply lasts this long. */
export const MEMORY_DAYS = 30
/** A post whose check keeps failing is dropped from the queue after this many days. */
export const CHECK_GIVE_UP_DAYS = 30
/** After a send whose outcome is unknown, keep checking this long: the reply may appear late. */
export const UNCERTAIN_HOLD_MS = 2 * 3600_000
/** Checks per scheduled run (oldest attempt first), well inside Devvit's 30 s per request. */
export const CHECKS_PER_RUN = 10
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
  // Blockquote markers don't change what a line links to.
  const prose = stripCode(
    String(text || '').replace(/^[ ]{0,3}(?:>[ ]?)+/gm, ''),
  )
  const urls: string[] = []
  // Reference definitions ([ref]: https://...) render nothing by themselves: keep them aside and use only the
  // ones a reference in the text points to.
  const defs = new Map<string, string>()
  let rest = prose.replace(
    /^[ ]{0,3}\[([^\]]+)\]:[ \t]*(?:\n[ \t]*)?<?([^\s>]+)>?.*$/gm,
    (_m, label: string, dest: string) => {
      const key = label.trim().toLowerCase()
      if (!defs.has(key)) defs.set(key, dest)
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
  // [text][ref], [ref][] and [ref]: the destination comes from the definition; the text never counts.
  rest = rest.replace(
    /\[([^\]]*)\](?:\[([^\]]*)\])?/g,
    (_m, text: string, ref: string | undefined) => {
      const dest = defs.get((ref || text).trim().toLowerCase())
      if (dest) urls.push(dest)
      return ' '
    },
  )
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

/** Keep every link under the path the post used, even after a rename. Reconciliation
 * reads these links back to decide whether the reply still belongs on the post. */
function formatRepo(ref: RepoRef, data: RepoData, now: Date): string {
  const linked = `${ref.owner}/${ref.repo}`
  const base = `https://github.com/${linked}`
  const renamed =
    data.fullName && data.fullName.toLowerCase() !== linked.toLowerCase()
      ? ` (now ${esc(data.fullName)})`
      : ''
  const name = `[${esc(linked)}](${base})${renamed}`
  const first = data.firstCommit
  const history: string[] = []
  const dates: string[] = []
  let age = 'No commits yet'
  if (first) {
    age =
      Date.parse(first.date) > now.getTime()
        ? 'Future commit date'
        : `${RepoAge.formatAge(first.date, now)} old`
    const date = ymd(first.date)
    const commit = /^[a-f0-9]{40}$/i.test(first.sha)
      ? `[${date} · ${first.sha.slice(0, 7)}](${base}/commit/${first.sha})`
      : date
    history.push(`Oldest commit ${commit}`)
  } else if (data.incomplete) {
    age = data.createdAt
      ? `${RepoAge.formatAge(data.createdAt, now)} on GitHub`
      : 'Age unavailable'
    history.push('Oldest commit unavailable')
  }
  if (data.commitCount) {
    const count = data.commitCount.toLocaleString('en-US')
    history.push(
      `[${count} ${data.commitCount === 1 ? 'commit' : 'commits'}](${base}/commits/)`,
    )
  }
  if (data.createdAt) {
    const older =
      first &&
      Date.parse(data.createdAt) - Date.parse(first.date) > 30 * DAY * 1000
    dates.push(
      `On GitHub since ${ymd(data.createdAt)}${older ? ' (history is older)' : ''}`,
    )
  }
  if (data.pushedAt && !data.empty)
    dates.push(`Last push (any branch) ${ymd(data.pushedAt)}`)
  return [`${name} · **${age}**`, history.join(' · '), dates.join(' · ')]
    .filter(Boolean)
    .join('  \n')
}

export function formatComment(
  rows: {ref: RepoRef; data: RepoData}[],
  now = new Date(),
): string {
  return [
    ...rows.map(({ref, data}) => formatRepo(ref, data, now)),
    "I'm an app this community's moderators installed. History covers the default branch. Dates can be backdated, and projects can predate GitHub.",
  ].join('\n\n')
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

const lower = (r: RepoRef): string => `${r.owner}/${r.repo}`.toLowerCase()

/**
 * Makes the app's replies on a post match the post, using Reddit as the only record of what was posted:
 * if the post is deleted or removed (or the check was queued by a deletion), every reply goes; if it no longer
 * links a repository a reply describes, that reply goes; if there is more than one reply, all but the oldest go.
 * The check is finished only when Reddit confirmed everything and no hold is pending; otherwise it stays
 * queued. Throws when Reddit can't confirm. Safe to repeat.
 */
export async function reconcile(postId: string, deps: Deps): Promise<string> {
  const check = await deps.getCheck(postId)
  // A deletion needs no post read (Reddit may not return deleted posts at all): every reply goes.
  const read: ReadResult = check?.deleted
    ? {status: 'gone'}
    : await deps.readPost(postId)
  if (read.status === 'error') throw new Error('post could not be read')
  const listed = await deps.appComments(postId)
  const mine = [...listed.comments].sort((a, b) => a.createdAt - b.createdAt)
  const doomed = new Set<string>()
  const gone = read.status === 'gone' || read.post.removed || check?.deleted
  if (gone) {
    for (const c of mine) doomed.add(c.id)
  } else if (read.status === 'ok') {
    const linked = new Set(extractRepos(read.post.selftext, 50).map(lower))
    for (const c of mine) {
      if (extractRepos(c.body, 50).some(r => !linked.has(lower(r))))
        doomed.add(c.id)
    }
    for (const c of mine.filter(x => !doomed.has(x.id)).slice(1))
      doomed.add(c.id)
  }
  for (const id of doomed) await deps.deleteComment(id)
  if (!listed.complete) throw new Error('comment listing was cut short')
  if (check && !(check.holdUntil > deps.now()))
    await deps.finishCheck(postId, check.gen)
  return doomed.size
    ? `removed ${doomed.size} repl${doomed.size === 1 ? 'y' : 'ies'}`
    : 'replies match the post'
}

/**
 * Handles one post. Delivery is at-least-once and several can run at once, so the reply is reserved atomically
 * (SET NX) and the post queued for a check before the comment is sent; the comment is never sent twice and a
 * failed send is not retried. Whatever happens after the send (timeouts, edits, deletions) the check makes the
 * replies match the post.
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

  const rows: {ref: RepoRef; data: RepoData}[] = []
  const deadline = deps.now() + LOOKUP_BUDGET_MS
  const budget = new AbortController()
  const timer = setTimeout(() => budget.abort(), LOOKUP_BUDGET_MS)
  try {
    for (const ref of refs) {
      if (budget.signal.aborted || deps.now() >= deadline) break
      try {
        rows.push({
          ref,
          data: await deps.lookup(ref.owner, ref.repo, budget.signal),
        })
      } catch (err) {
        deps.log(`post ${post.id}: a lookup failed`)
        // GitHub is rate limiting: don't spend more requests on this post.
        if ((err as {rateLimited?: boolean} | undefined)?.rateLimited) break
      }
    }
  } finally {
    clearTimeout(timer)
    budget.abort()
  }
  if (!rows.length) return 'no repository could be looked up'

  // Re-read the post: it may have been removed, locked, edited or deleted while we looked things up.
  const read = await deps.readPost(post.id)
  if (read.status !== 'ok')
    return read.status === 'gone' ? 'deleted' : 'post could not be re-read'
  const stale = ineligible({...read.post, authorName: post.authorName}, deps)
  if (stale) return stale
  const stillLinked = new Set(extractRepos(read.post.selftext, 50).map(lower))
  const keep = rows.filter(r => stillLinked.has(lower(r.ref)))
  if (!keep.length) return 'links removed by an edit'

  // The marker may be gone (expired, reinstalled): Reddit itself says whether the app already replied.
  let existing: {comments: AppComment[]; complete: boolean}
  try {
    existing = await deps.appComments(post.id)
  } catch {
    return 'could not check for an existing reply'
  }
  if (existing.comments.length) return 'already replied'
  if (!existing.complete) return 'could not check for an existing reply'

  const dayKey = `count:${ymd(deps.now())}`
  if (!manual && (await deps.bump(dayKey, 2 * DAY)) > deps.dailyCap) {
    await deps.unbump(dayKey)
    return `daily cap of ${deps.dailyCap} reached`
  }
  if (!(await deps.reserve(`reply:${post.id}`, '1', MEMORY_DAYS * DAY))) {
    if (!manual) await deps.unbump(dayKey)
    return 'already handled'
  }
  // Book the check before sending, with a hold: from here on, whatever happens (including a send that times
  // out or a reply that shows up late), the post is checked again until the hold has passed.
  await deps.queueCheck(post.id, {holdUntil: deps.now() + UNCERTAIN_HOLD_MS})
  let commentId = ''
  try {
    commentId = (
      await deps.comment(post.id, formatComment(keep, new Date(deps.now())))
    ).id
  } catch {
    deps.log(
      `post ${post.id}: comment failed or timed out (not retried; the check settles it)`,
    )
  }
  try {
    const result = await reconcile(post.id, deps)
    if (!commentId) return `comment failed; ${result}`
    return result === 'replies match the post'
      ? `replied ${commentId}`
      : `replied ${commentId}, then ${result}`
  } catch {
    return commentId
      ? `replied ${commentId}; check pending`
      : 'comment failed; check pending'
  }
}

/** The post was deleted or removed: remove the app's replies (rechecked hourly until Reddit confirms). */
export async function handleDelete(
  postId: string,
  deps: Deps,
): Promise<string> {
  await deps.queueCheck(postId, {deleted: true})
  return reconcile(postId, deps)
}

/** The post was edited: remove replies that describe repositories it no longer links. */
export async function handleEdit(postId: string, deps: Deps): Promise<string> {
  await deps.queueCheck(postId)
  return reconcile(postId, deps)
}

/**
 * Scheduled task: checks queued posts, oldest attempt first, at most CHECKS_PER_RUN per run. Checks older
 * than CHECK_GIVE_UP_DAYS are dropped whether or not they succeed.
 */
export async function runChecks(deps: Deps): Promise<string> {
  const maxAge = CHECK_GIVE_UP_DAYS * DAY * 1000
  const all = Object.entries(await deps.pendingChecks())
  let dropped = 0
  for (const [postId, check] of all) {
    if (deps.now() - check.since > maxAge) {
      await deps.dropCheck(postId)
      dropped += 1
    }
  }
  const batch = all
    .filter(([, c]) => deps.now() - c.since <= maxAge)
    .sort((a, b) => a[1].tried - b[1].tried)
    .slice(0, CHECKS_PER_RUN)
  let done = 0
  let failed = 0
  for (const [postId] of batch) {
    await deps.markTried(postId)
    try {
      await reconcile(postId, deps)
      done += 1
    } catch {
      failed += 1
    }
  }
  return `${done} checked, ${failed} failed, ${dropped} given up, ${all.length - dropped - batch.length} waiting`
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
