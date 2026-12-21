// Devvit glue: routes Reddit's trigger, menu, scheduler and settings-validation calls to app.ts.
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit, redis, settings} from '@devvit/web/server'
import type {
  MenuItemRequest,
  OnPostCreateRequest,
  OnPostDeleteRequest,
  OnPostUpdateRequest,
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {
  type AppComment,
  type Check,
  type Deps,
  handleDelete,
  handleEdit,
  handlePost,
  type ReadResult,
  runChecks,
  validateCap,
} from './app.ts'
import RepoAge, {type Platform} from './vendor/core.cjs'

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const out = await route(reqMsg)
    writeJson(200, out, rspMsg)
  } catch (err) {
    console.error(`server error (${err instanceof Error ? err.name : 'error'})`)
    writeJson(500, {error: 'server error', status: 500}, rspMsg)
  }
}

async function route(reqMsg: IncomingMessage): Promise<PartialJsonValue> {
  if (reqMsg.method !== 'POST') return {error: 'not found', status: 404}
  switch (reqMsg.url) {
    case '/internal/on/post/create':
      return onPostCreate(await readJson<OnPostCreateRequest>(reqMsg))
    case '/internal/on/post/update':
      return onPostUpdate(await readJson<OnPostUpdateRequest>(reqMsg))
    case '/internal/on/post/delete':
      return onPostDelete(await readJson<OnPostDeleteRequest>(reqMsg))
    case '/internal/scheduler/check':
      await readJson<unknown>(reqMsg)
      console.log(`scheduled check: ${await runChecks(await deps())}`)
      return {}
    case '/internal/menu/post/reply':
      return onMenuReply(await readJson<MenuItemRequest>(reqMsg))
    case '/internal/settings/validate-cap': {
      const body = await readJson<{value?: unknown}>(reqMsg)
      const error = validateCap(body.value)
      return error ? {success: false, error} : {success: true}
    }
    default:
      return {error: 'not found', status: 404}
  }
}

/**
 * Reads a post from Reddit. Event payloads aren't used for this: in a real PostCreate event isSelf was missing.
 * 'gone' only when Reddit says the post was deleted; any other failure is 'error' (unsure).
 */
async function readPost(id: string): Promise<ReadResult> {
  let p: Awaited<ReturnType<typeof reddit.getPostById>>
  try {
    p = await reddit.getPostById(id as `t3_${string}`)
  } catch (err) {
    return /\b404\b/.test(String(err)) ? {status: 'gone'} : {status: 'error'}
  }
  // Only the post's own deletion counts; a deleted author account leaves the post up.
  if (p.removedByCategory === 'deleted') return {status: 'gone'}
  const own = `https://www.reddit.com${p.permalink}`
  return {
    status: 'ok',
    post: {
      id: p.id,
      // A text post's url is its own permalink; link posts, crossposts and galleries (/gallery/<id>) point
      // elsewhere. (post.gallery is not usable here: it had one entry on a plain text post.)
      isSelf:
        p.url.replace(/\/?$/, '/') === own.replace(/\/?$/, '/') &&
        !p.pollData &&
        !p.crosspostParentId,
      selftext: p.body ?? '',
      createdAt: p.createdAt.getTime(),
      authorName: p.authorName,
      removed: p.removed || p.spam || !!p.removedByCategory,
      locked: p.locked,
      archived: p.archived,
    },
  }
}

// Reply triggers never throw: a failed trigger may be delivered again, and a reply must not be repeated.
async function safely(
  what: string,
  fn: () => Promise<string>,
): Promise<TriggerResponse> {
  try {
    console.log(`${what}: ${await fn()}`)
  } catch (err) {
    console.error(
      `${what}: failed (${err instanceof Error ? err.name : 'error'})`,
    )
  }
  return {}
}

// Check triggers throw on failure so Reddit delivers them again; the hourly check also retries them.
async function retried(
  what: string,
  fn: () => Promise<string>,
): Promise<TriggerResponse> {
  try {
    console.log(`${what}: ${await fn()}`)
    return {}
  } catch (err) {
    console.error(
      `${what}: failed, will be retried (${err instanceof Error ? err.name : 'error'})`,
    )
    throw err
  }
}

async function onPostCreate(
  req: OnPostCreateRequest,
): Promise<TriggerResponse> {
  const id = req.post?.id
  if (!id) return {}
  return safely(`post ${id}`, async () => {
    const read = await readPost(id)
    return read.status === 'ok'
      ? handlePost(read.post, await deps())
      : `post could not be read (${read.status})`
  })
}

async function onPostUpdate(
  req: OnPostUpdateRequest,
): Promise<TriggerResponse> {
  const id = req.post?.id
  if (!id) return {}
  return retried(`edit ${id}`, async () => handleEdit(id, await deps()))
}

async function onPostDelete(
  req: OnPostDeleteRequest,
): Promise<TriggerResponse> {
  return retried(`delete ${req.postId}`, async () =>
    handleDelete(req.postId, await deps()),
  )
}

async function onMenuReply(req: MenuItemRequest): Promise<UiResponse> {
  const read = await readPost(req.targetId)
  const outcome =
    read.status === 'ok'
      ? await handlePost(read.post, await deps(), {manual: true})
      : 'post could not be read'
  const ok = outcome.startsWith('replied')
  return {
    showToast: {
      text: ok ? 'Replied with repository ages.' : `Repo Age: ${outcome}.`,
      appearance: ok ? 'success' : 'neutral',
    },
  }
}

/** GitHub results are not cached: nothing derived from a post outlives the request that looked it up. */
const noCache: Platform = {
  get: async () => undefined,
  set: async () => {},
  token: async () => (await settings.get<string>('githubToken')) ?? '',
}

const inSeconds = (s: number): Date => new Date(Date.now() + s * 1000)

async function deps(): Promise<Deps> {
  const cap = await settings.get<number>('dailyCap')
  const appName = context.appName ?? 'repo-age'
  return {
    reserve: async (key, value, seconds) => {
      const token = `${value}#${randomUUID()}`
      await redis.set(key, token, {nx: true, expiration: inSeconds(seconds)})
      if ((await redis.get(key)) !== token) return false
      await redis.set(key, value, {expiration: inSeconds(seconds)}) // drop the token, keep the value
      return true
    },
    getValue: async key => (await redis.get(key)) ?? undefined,
    setValue: async (key, value, seconds) => {
      await redis.set(key, value, {expiration: inSeconds(seconds)})
    },
    bump: async (key, seconds) => {
      await redis.set(key, '0', {nx: true, expiration: inSeconds(seconds)}) // created with its expiry
      return redis.incrBy(key, 1)
    },
    unbump: async key => {
      await redis.incrBy(key, -1)
    },
    lookup: (owner, repo, signal) =>
      RepoAge.lookup(owner, repo, noCache, {
        retryDelays: [1000, 3000],
        fetchImpl: (url, init) => fetch(url, {...init, signal}),
      }),
    readPost,
    appComments: async postId => {
      const listing = reddit.getComments({
        postId: postId as `t3_${string}`,
        depth: 1,
        limit: 5000,
        pageSize: 100,
      })
      const all = await listing.all()
      return {
        comments: all
          .filter(
            c =>
              c.parentId === postId &&
              c.authorName.toLowerCase() === appName.toLowerCase(),
          )
          .map(
            (c): AppComment => ({
              id: c.id,
              body: c.body,
              createdAt: c.createdAt.getTime(),
            }),
          ),
        complete: !listing.hasMore,
      }
    },
    comment: async (postId, text) => {
      const c = await reddit.submitComment({id: postId as `t3_${string}`, text})
      return {id: c.id}
    },
    deleteComment: async commentId => {
      const c = await reddit.getCommentById(commentId as `t1_${string}`)
      await c.delete()
    },
    queueCheck: async (postId, opts = {}) => {
      const old = parseCheck(await redis.hGet('checks', postId))
      const gen = randomUUID()
      const next: Check = {
        since: old?.since ?? Date.now(),
        deleted: !!(old?.deleted || opts.deleted),
        holdUntil: Math.max(old?.holdUntil ?? 0, opts.holdUntil ?? 0),
        gen,
        tried: old?.tried ?? 0,
      }
      await redis.hSet('checks', {[postId]: JSON.stringify(next)})
      return gen
    },
    getCheck: async postId => parseCheck(await redis.hGet('checks', postId)),
    finishCheck: async (postId, gen) => {
      // Remove only the generation that was checked: a re-queue in between (a new edit or delete) survives.
      const tx = await redis.watch('checks')
      const cur = parseCheck(await redis.hGet('checks', postId))
      if (cur?.gen !== gen) {
        await tx.unwatch()
        return
      }
      await tx.multi()
      await tx.hDel('checks', [postId])
      await tx.exec()
    },
    dropCheck: async postId => {
      await redis.hDel('checks', [postId])
    },
    markTried: async postId => {
      const cur = parseCheck(await redis.hGet('checks', postId))
      if (cur)
        await redis.hSet('checks', {
          [postId]: JSON.stringify({...cur, tried: Date.now()}),
        })
    },
    pendingChecks: async () => {
      const out: Record<string, Check> = {}
      for (const [k, v] of Object.entries(
        (await redis.hGetAll('checks')) ?? {},
      )) {
        const c = parseCheck(v)
        if (c) out[k] = c
      }
      return out
    },
    appName,
    autoReply: (await settings.get<boolean>('autoReply')) ?? true,
    dailyCap: typeof cap === 'number' && cap >= 1 && cap <= 50 ? cap : 10,
    now: () => Date.now(),
    log: msg => console.log(msg),
  }
}

function parseCheck(raw: string | undefined): Check | undefined {
  if (!raw) return undefined
  try {
    const c = JSON.parse(raw) as Partial<Check>
    return typeof c.since === 'number' && typeof c.gen === 'string'
      ? {
          since: c.since,
          deleted: !!c.deleted,
          holdUntil: Number(c.holdUntil) || 0,
          gen: c.gen,
          tried: Number(c.tried) || 0,
        }
      : undefined
  } catch {
    return undefined
  }
}

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  reqMsg.on('data', chunk => chunks.push(chunk))
  await once(reqMsg, 'end')
  return JSON.parse(`${Buffer.concat(chunks)}`)
}

function writeJson(
  status: number,
  json: PartialJsonValue,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  rsp.writeHead(status, {
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
