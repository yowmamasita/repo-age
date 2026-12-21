// Devvit glue: routes Reddit's trigger, menu and settings-validation calls to app.ts.
import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, reddit, redis, settings} from '@devvit/web/server'
import type {
  MenuItemRequest,
  OnPostSubmitRequest,
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {type Deps, handlePost, type Post, validateCap} from './app.ts'
import RepoAge, {type Platform} from './vendor/core.cjs'

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    const out = await route(reqMsg)
    writeJson(200, out, rspMsg)
  } catch (err) {
    const msg = `server error; ${err instanceof Error ? err.stack : err}`
    console.error(msg)
    writeJson(500, {error: msg, status: 500}, rspMsg)
  }
}

async function route(reqMsg: IncomingMessage): Promise<PartialJsonValue> {
  if (reqMsg.method !== 'POST') return {error: 'not found', status: 404}
  switch (reqMsg.url) {
    case '/internal/on/post/submit':
      return onPostSubmit(await readJson<OnPostSubmitRequest>(reqMsg))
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

async function onPostSubmit(
  req: OnPostSubmitRequest,
): Promise<TriggerResponse> {
  const p = req.post
  if (!p) return {}
  const post: Post = {
    id: p.id,
    isSelf: p.isSelf,
    selftext: p.selftext,
    authorName: req.author?.name,
    spam: p.spam,
    deleted: p.deleted,
  }
  // Never throw from here: a failed trigger may be delivered again.
  try {
    console.log(`post ${post.id}: ${await handlePost(post, await deps())}`)
  } catch (err) {
    console.error(`post ${post.id}: ${err instanceof Error ? err.stack : err}`)
  }
  return {}
}

async function onMenuReply(req: MenuItemRequest): Promise<UiResponse> {
  const p = await reddit.getPostById(req.targetId as `t3_${string}`)
  const post: Post = {
    id: p.id,
    isSelf: !p.url || p.url.includes('/comments/'),
    selftext: p.body ?? '',
    authorName: p.authorName,
  }
  const outcome = await handlePost(post, await deps(), {manual: true})
  const ok = outcome.startsWith('replied')
  return {
    showToast: {
      text: ok ? 'Replied with repository ages.' : `Repo Age: ${outcome}.`,
      appearance: ok ? 'success' : 'neutral',
    },
  }
}

/** GitHub results are cached in this installation's Redis for as long as core.js says (a day at most). */
const cache: Platform = {
  get: async (key: string) => {
    const v = await redis.get(`gh:${key}`)
    return v ? JSON.parse(v) : undefined
  },
  set: async (key: string, value: unknown) => {
    const expires =
      (value as {expires?: number} | undefined)?.expires ??
      Date.now() + 3600_000
    const ttl = Math.max(
      60,
      Math.min(86400, Math.ceil((expires - Date.now()) / 1000)),
    )
    await redis.set(`gh:${key}`, JSON.stringify(value), {
      expiration: new Date(Date.now() + ttl * 1000),
    })
  },
  token: async () => (await settings.get<string>('githubToken')) ?? '',
}

async function deps(): Promise<Deps> {
  const cap = await settings.get<number>('dailyCap')
  return {
    incr: key => redis.incrBy(key, 1),
    expire: async (key, seconds) => {
      await redis.expire(key, seconds)
    },
    setValue: async (key, value, seconds) => {
      await redis.set(key, value, {
        expiration: new Date(Date.now() + seconds * 1000),
      })
    },
    lookup: (owner, repo) => RepoAge.lookup(owner, repo, cache),
    comment: async (postId, text) => {
      const c = await reddit.submitComment({id: postId as `t3_${string}`, text})
      return {id: c.id}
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
