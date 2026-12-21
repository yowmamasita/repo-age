// Devvit glue: routes Reddit's trigger, menu and settings-validation calls to app.ts.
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
  type Deps,
  handleDelete,
  handleEdit,
  handlePost,
  type Post,
  validateCap,
} from './app.ts'
import RepoAge, {type Platform, type RepoData} from './vendor/core.cjs'

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const out = await route(reqMsg)
    writeJson(200, out, rspMsg)
  } catch (err) {
    console.error(`server error; ${err instanceof Error ? err.message : err}`)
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

const ms = (t: number): number => (t < 1e12 ? t * 1000 : t) // PostV2 timestamps are in seconds

function fromEvent(
  p: NonNullable<OnPostCreateRequest['post']>,
  authorName?: string,
): Post {
  return {
    id: p.id,
    isSelf: p.isSelf && !p.crosspostParentId && !p.isPoll && !p.isGallery,
    selftext: p.selftext,
    createdAt: ms(p.createdAt),
    authorName,
    removed: p.spam || p.deleted,
  }
}

async function fromReddit(id: string): Promise<Post | undefined> {
  try {
    const p = await reddit.getPostById(id as `t3_${string}`)
    const own = `https://www.reddit.com${p.permalink}`
    return {
      id: p.id,
      // A text post's url is its own permalink; link posts, crossposts and galleries point elsewhere.
      isSelf: p.url.replace(/\/?$/, '/') === own.replace(/\/?$/, '/'),
      selftext: p.body ?? '',
      createdAt: p.createdAt.getTime(),
      authorName: p.authorName,
      removed: p.removed || p.spam || !!p.removedByCategory,
      locked: p.locked,
      archived: p.archived,
    }
  } catch {
    return undefined // deleted or not visible
  }
}

// Never throw from triggers: a failed trigger may be delivered again.
async function safely(
  what: string,
  fn: () => Promise<string>,
): Promise<TriggerResponse> {
  try {
    console.log(`${what}: ${await fn()}`)
  } catch (err) {
    console.error(`${what}: ${err instanceof Error ? err.message : err}`)
  }
  return {}
}

async function onPostCreate(
  req: OnPostCreateRequest,
): Promise<TriggerResponse> {
  const p = req.post
  if (!p) return {}
  return safely(`post ${p.id}`, async () =>
    handlePost(fromEvent(p, req.author?.name), await deps()),
  )
}

async function onPostUpdate(
  req: OnPostUpdateRequest,
): Promise<TriggerResponse> {
  const p = req.post
  if (!p) return {}
  return safely(`edit ${p.id}`, async () =>
    handleEdit(fromEvent(p, req.author?.name), await deps()),
  )
}

async function onPostDelete(
  req: OnPostDeleteRequest,
): Promise<TriggerResponse> {
  return safely(`delete ${req.postId}`, async () =>
    handleDelete(req.postId, await deps()),
  )
}

async function onMenuReply(req: MenuItemRequest): Promise<UiResponse> {
  const post = await fromReddit(req.targetId)
  const outcome = post
    ? await handlePost(post, await deps(), {manual: true})
    : 'post not found'
  const ok = outcome.startsWith('replied')
  return {
    showToast: {
      text: ok ? 'Replied with repository ages.' : `Repo Age: ${outcome}.`,
      appearance: ok ? 'success' : 'neutral',
    },
  }
}

/** Only the fields the reply needs are cached: no commit messages or URLs. */
function slim(data: RepoData): RepoData {
  return {
    ...data,
    firstCommit: data.firstCommit
      ? {sha: '', date: data.firstCommit.date, message: '', url: ''}
      : null,
  }
}

/** GitHub results are cached in this installation's Redis for as long as core.js says (a day at most). */
const cache: Platform = {
  get: async (key: string) => {
    const v = await redis.get(`gh:${key}`)
    return v ? JSON.parse(v) : undefined
  },
  set: async (key: string, value: unknown) => {
    const entry = value as {expires?: number; data?: RepoData} | undefined
    const stored = entry?.data ? {...entry, data: slim(entry.data)} : entry
    const expires = entry?.expires ?? Date.now() + 3600_000
    const ttl = Math.max(
      60,
      Math.min(86400, Math.ceil((expires - Date.now()) / 1000)),
    )
    await redis.set(`gh:${key}`, JSON.stringify(stored), {
      expiration: new Date(Date.now() + ttl * 1000),
    })
  },
  token: async () => (await settings.get<string>('githubToken')) ?? '',
}

const inSeconds = (s: number): Date => new Date(Date.now() + s * 1000)

async function deps(): Promise<Deps> {
  const cap = await settings.get<number>('dailyCap')
  return {
    claim: async (key, seconds) => {
      const token = randomUUID()
      await redis.set(key, token, {nx: true, expiration: inSeconds(seconds)})
      return (await redis.get(key)) === token
    },
    release: async key => {
      await redis.del(key)
    },
    getValue: async key => (await redis.get(key)) ?? undefined,
    setValue: async (key, value, seconds) => {
      await redis.set(key, value, {expiration: inSeconds(seconds)})
    },
    bump: async (key, seconds) => {
      await redis.set(key, '0', {nx: true, expiration: inSeconds(seconds)}) // created with its expiry
      return redis.incrBy(key, 1)
    },
    peekCount: async key => Number((await redis.get(key)) ?? 0),
    lookup: (owner, repo) =>
      RepoAge.lookup(owner, repo, cache, {retryDelays: [1000, 3000]}),
    recheck: fromReddit,
    comment: async (postId, text) => {
      const c = await reddit.submitComment({id: postId as `t3_${string}`, text})
      return {id: c.id}
    },
    deleteComment: async commentId => {
      const c = await reddit.getCommentById(commentId as `t1_${string}`)
      await c.delete()
    },
    appName: context.appName ?? 'repo-age',
    autoReply: (await settings.get<boolean>('autoReply')) ?? true,
    dailyCap: typeof cap === 'number' && cap >= 1 && cap <= 50 ? cap : 10,
    now: () => Date.now(),
    log: msg => console.log(msg),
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
