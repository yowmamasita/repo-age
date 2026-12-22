import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  type AppComment,
  CHECK_GIVE_UP_DAYS,
  CHECKS_PER_RUN,
  type Check,
  type Deps,
  extractRepos,
  formatComment,
  handleDelete,
  handleEdit,
  handlePost,
  MEMORY_DAYS,
  type Post,
  type ReadResult,
  reconcile,
  runChecks,
  validateCap,
} from './app.ts'
import type {RepoData} from './vendor/core.cjs'

const NOW = Date.parse('2026-12-21T04:00:00Z')
const data: RepoData = {
  fullName: 'octocat/Hello-World',
  createdAt: '2011-01-26T19:01:12Z',
  pushedAt: '2026-12-17T14:15:00Z',
  defaultBranch: 'master',
  commitCount: 3,
  empty: false,
  incomplete: false,
  firstCommit: {
    sha: `a6b1c2d${'0'.repeat(33)}`,
    date: '2011-01-26T19:06:43Z',
    message: 'm',
    url: 'u',
  },
}
const post = (over: Partial<Post> = {}): Post => ({
  id: 't3_abc',
  isSelf: true,
  selftext: 'see https://github.com/octocat/Hello-World',
  createdAt: NOW - 60_000,
  authorName: 'alice',
  ...over,
})

/** An in-memory Reddit: posts (or 'gone' / 'error') and the app's comments. */
function fake(over: Partial<Deps> = {}) {
  const store = new Map<string, string>()
  const posts = new Map<string, Post | 'gone' | 'error'>([['t3_abc', post()]])
  const comments: (AppComment & {postId: string; deleted?: boolean})[] = []
  const checks = new Map<string, Check>()
  const listingComplete = {value: true}
  let gens = 0
  const logs: string[] = []
  let n = 0
  let clock = NOW
  const deps: Deps = {
    reserve: async (key, value) => {
      if (store.has(key)) return false
      store.set(key, value)
      return true
    },
    getValue: async key => store.get(key),
    setValue: async (key, value) => {
      store.set(key, value)
    },
    bump: async key => {
      const v = Number(store.get(key) ?? 0) + 1
      store.set(key, String(v))
      return v
    },
    unbump: async key => {
      store.set(key, String(Number(store.get(key) ?? 0) - 1))
    },
    lookup: async () => data,
    readPost: async (id): Promise<ReadResult> => {
      const p = posts.get(id)
      if (p === 'error') return {status: 'error'}
      if (!p || p === 'gone') return {status: 'gone'}
      return {status: 'ok', post: p}
    },
    appComments: async postId => ({
      comments: comments
        .filter(c => c.postId === postId && !c.deleted)
        .map(({id, body, createdAt}) => ({id, body, createdAt})),
      complete: listingComplete.value,
    }),
    comment: async (postId, text) => {
      n += 1
      clock += 1
      const id = `t1_${n}`
      comments.push({id, postId, body: text, createdAt: clock})
      return {id}
    },
    deleteComment: async id => {
      const c = comments.find(x => x.id === id)
      if (c) c.deleted = true
    },
    queueCheck: async (postId, opts = {}) => {
      const old = checks.get(postId)
      const gen = `g${++gens}`
      checks.set(postId, {
        since: old?.since ?? deps.now(),
        deleted: !!(old?.deleted || opts.deleted),
        holdUntil: Math.max(old?.holdUntil ?? 0, opts.holdUntil ?? 0),
        gen,
        tried: old?.tried ?? 0,
      })
      return gen
    },
    getCheck: async postId => checks.get(postId),
    finishCheck: async (postId, gen) => {
      if (checks.get(postId)?.gen === gen) checks.delete(postId)
    },
    dropCheck: async postId => {
      checks.delete(postId)
    },
    markTried: async postId => {
      const c = checks.get(postId)
      if (c) checks.set(postId, {...c, tried: deps.now()})
    },
    pendingChecks: async () => Object.fromEntries(checks),
    appName: 'repo-age',
    autoReply: true,
    dailyCap: 2,
    now: () => NOW,
    log: msg => logs.push(msg),
    ...over,
  }
  const live = (postId = 't3_abc') =>
    comments.filter(c => c.postId === postId && !c.deleted)
  return {deps, store, posts, comments, checks, logs, live, listingComplete}
}

test('extractRepos: link destinations and bare URLs on github.com only, outside code', () => {
  const t =
    'Check [this](https://github.com/Kheopsian/Hydranos) and github.com/foo/bar.git, again https://www.github.com/kheopsian/hydranos/tree/main and https://github.com/topics/rust (https://github.com/a/b).'
  assert.deepEqual(extractRepos(t), [
    {owner: 'Kheopsian', repo: 'Hydranos'},
    {owner: 'foo', repo: 'bar'},
    {owner: 'a', repo: 'b'},
  ])
  const tricky = [
    'https://notgithub.com/a/b',
    'https://gist.github.com/a/b',
    'https://example.com/github.com/foo/bar',
    'https://example.net/?q=github.com/x/y',
    'user@github.com/a/b',
    '[github.com/label/only](https://example.com/elsewhere)',
    '`https://github.com/in/code`',
    '```\nhttps://github.com/in/block\n```',
    '    https://github.com/indented/code',
  ].join('\n')
  assert.deepEqual(extractRepos(tricky), [])
  assert.equal(
    extractRepos(
      'https://github.com/a/1 https://github.com/a/2 https://github.com/a/3 https://github.com/a/4',
    ).length,
    3,
  )
})

const ref = {owner: 'octocat', repo: 'Hello-World'}
const base = 'https://github.com/octocat/Hello-World'
const render = (over: Partial<RepoData> = {}) =>
  formatComment([{ref, data: {...data, ...over}}], new Date(NOW))

/** Every table line has five cells, and a blank line ends the table before the note. */
const assertTable = (reply: string, repos: number) => {
  const [table = '', note] = reply.split('\n\n')
  const lines = table.split('\n')
  assert.equal(lines.length, repos + 2)
  for (const line of lines)
    assert.equal(line.match(/(?<!\\)\|/g)?.length, 6, line)
  assert.match(note ?? '', /^I'm an app/)
}

test('a pipe in a name from GitHub cannot add a column', () => {
  assertTable(render({fullName: 'octocat/a|b'}), 1)
})

test('reply is a table linking the dated short SHA to the full commit and the count to history', () => {
  const t = render()
  assert.equal(
    t.split('\n\n')[0],
    [
      '| Repository | Age | Oldest commit | Commits | On GitHub since |',
      '|:--|:--|:--|--:|:--|',
      `| [octocat/Hello-World](${base}) | **15 y 10 mo** | [2011-01-26 · a6b1c2d](${base}/commit/a6b1c2d${'0'.repeat(33)}) | [3](${base}/commits/) | 2011-01-26 |`,
    ].join('\n'),
  )
  assert.match(t, /moderators installed.*default branch/)
  assert.deepEqual(extractRepos(t), [ref])
  assert.ok(render({commitCount: 12345}).includes(`[12,345](${base}/commits/)`))
})

test('links stay with their own repository, even for imported histories and escaped names', () => {
  const second = {owner: 'o', repo: 'my_repo'}
  const sha = 'b'.repeat(40)
  const t = formatComment(
    [
      {ref, data},
      {
        ref: second,
        data: {
          ...data,
          fullName: 'o/my_repo',
          createdAt: '2026-01-01T00:00:00Z',
          firstCommit: {
            sha,
            date: '2020-01-01T00:00:00Z',
            message: 'do not quote',
            url: 'https://example.org/',
          },
        },
      },
    ],
    new Date(NOW),
  )
  assert.match(t, /\n\| \[o\/my\\_repo\]/)
  assertTable(t, 2)
  assert.match(t, /\| 2026-01-01 \(history is older\) \|/)
  assert.deepEqual(extractRepos(t), [ref, second])
  assert.deepEqual(
    [...t.matchAll(/\]\((https?:[^)]+)\)/g)].map(m => m[1]),
    [
      base,
      `${base}/commit/${data.firstCommit?.sha}`,
      `${base}/commits/`,
      'https://github.com/o/my_repo',
      `https://github.com/o/my_repo/commit/${sha}`,
      'https://github.com/o/my_repo/commits/',
    ],
  )
  assert.doesNotMatch(t, /do not quote|example\.org/)
})

test('a future date keeps the commit link without inventing an age', () => {
  const sha = 'd'.repeat(40)
  const t = render({
    firstCommit: {sha, date: '2027-01-01T00:00:00Z', message: '', url: ''},
  })
  assert.match(t, /Future commit date/)
  assert.ok(t.includes(`[2027-01-01 · ddddddd](${base}/commit/${sha})`))
  assert.doesNotMatch(t, /just now/)
})

test('a malformed SHA leaves a plain date, never an arbitrary link', () => {
  const t = render({
    firstCommit: {
      sha: `${'a'.repeat(40)}](https://example.org)`,
      date: '2020-01-01T00:00:00Z',
      url: 'https://example.org/',
      message: '',
    },
  })
  assert.match(t, /\| 2020-01-01 \|/)
  assert.doesNotMatch(t, /example\.org|\/commit\//)
})

test('incomplete history never links a guessed commit, empty repos have no activity links', () => {
  const partial = {firstCommit: null, incomplete: true, pushedAt: null}
  const t = render(partial)
  assert.match(t, /15 y 10 mo on GitHub/)
  assert.match(t, /\| Unavailable \|/)
  assert.ok(t.includes(`[3](${base}/commits/)`))
  assert.doesNotMatch(t, /\/commit\//)
  const unknown = render({...partial, createdAt: null, commitCount: null})
  assert.match(unknown, /\*\*Unavailable\*\* \| Unavailable \| – \| – \|/)
  assert.doesNotMatch(unknown, /\/commits?\//)
  const empty = render({empty: true, firstCommit: null, commitCount: null})
  assert.match(empty, /No commits yet/)
  assert.match(empty, /\*\*No commits yet\*\* \| – \| – \| 2011-01-26 \|/)
  assert.doesNotMatch(empty, /\/commits?\//)
  for (const reply of [t, unknown, empty]) assertTable(reply, 1)
})

test('replies once; the marker blocks every later attempt; nothing about the repos is stored', async () => {
  const f = fake()
  assert.equal(await handlePost(post(), f.deps), 'replied t1_1')
  assert.equal(f.live().length, 1)
  assert.deepEqual([...f.store.keys()].sort(), [
    'count:2026-12-21',
    'reply:t3_abc',
  ])
  assert.equal(f.store.get('reply:t3_abc'), '1')
  assert.ok((f.checks.get('t3_abc')?.holdUntil ?? 0) > NOW) // held: checked again until a late reply would show
  assert.equal(await handlePost(post(), f.deps), 'already handled')
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'already handled',
  )
  assert.equal(f.live().length, 1)
})

test('concurrent and back-to-back deliveries reply once', async () => {
  const f = fake()
  const results = await Promise.all([
    handlePost(post(), f.deps),
    handlePost(post(), f.deps),
    handlePost(post(), f.deps),
  ])
  assert.equal(results.filter(r => r.startsWith('replied')).length, 1)
  assert.equal(f.live().length, 1)
  assert.equal(f.store.get('count:2026-12-21'), '1')
})

test('skips link posts, removed/locked/archived posts, own posts, old posts and posts without repositories', async () => {
  const f = fake()
  assert.equal(
    await handlePost(post({isSelf: false}), f.deps),
    'not a text post',
  )
  assert.equal(
    await handlePost(post({removed: true}), f.deps),
    'removed, locked or archived',
  )
  assert.equal(
    await handlePost(post({locked: true}), f.deps),
    'removed, locked or archived',
  )
  assert.equal(
    await handlePost(post({authorName: 'Repo-Age'}), f.deps),
    'own post',
  )
  assert.equal(
    await handlePost(post({selftext: 'no links'}), f.deps),
    'no GitHub repositories linked',
  )
  assert.equal(await handlePost(post({id: 't1_x'}), f.deps), 'not a post')
  assert.equal(
    await handlePost(post({createdAt: NOW - MEMORY_DAYS * 86400_000}), f.deps, {
      manual: true,
    }),
    'too old',
  )
  assert.equal(f.comments.length, 0)
})

test('a post removed, deleted, edited or unreadable during the lookup gets no reply and stays answerable', async () => {
  for (const [state, outcome] of [
    [post({removed: true}), 'removed, locked or archived'],
    ['gone', 'deleted'],
    ['error', 'post could not be re-read'],
    [post({selftext: 'link edited out'}), 'links removed by an edit'],
  ] as const) {
    const f = fake()
    f.deps.lookup = async () => {
      f.posts.set('t3_abc', state)
      return data
    }
    assert.equal(await handlePost(post(), f.deps), outcome)
    assert.equal(f.comments.length, 0)
    assert.equal(f.store.has('reply:t3_abc'), false)
  }
})

test('a reply describes only the repositories the post still links', async () => {
  const f = fake({lookup: async owner => ({...data, fullName: `${owner}/r`})})
  f.posts.set('t3_abc', post({selftext: 'now only https://github.com/b/r'}))
  assert.equal(
    await handlePost(
      post({selftext: 'https://github.com/a/r https://github.com/b/r'}),
      f.deps,
    ),
    'replied t1_1',
  )
  assert.match(f.live()[0]?.body ?? '', /b\/r/)
  assert.doesNotMatch(f.live()[0]?.body ?? '', /a\/r/)
})

test('the daily cap holds under concurrency; capped posts can be answered from the mod menu', async () => {
  const f = fake({dailyCap: 1})
  f.posts.set('t3_1', post({id: 't3_1'}))
  f.posts.set('t3_2', post({id: 't3_2'}))
  const [r1, r2] = await Promise.all([
    handlePost(post({id: 't3_1'}), f.deps),
    handlePost(post({id: 't3_2'}), f.deps),
  ])
  assert.deepEqual([r1, r2].sort(), ['daily cap of 1 reached', 'replied t1_1'])
  const capped = r1 === 'daily cap of 1 reached' ? 't3_1' : 't3_2'
  assert.match(
    await handlePost(post({id: capped}), f.deps, {manual: true}),
    /^replied/,
  )
  assert.equal(f.store.get('count:2026-12-21'), '1') // manual replies don't count
})

test('automatic replies switched off: only the mod menu replies', async () => {
  const f = fake({autoReply: false})
  assert.equal(await handlePost(post(), f.deps), 'automatic replies are off')
  assert.match(await handlePost(post(), f.deps, {manual: true}), /^replied/)
})

test('a send that times out after Reddit accepted it is kept once and never resent', async () => {
  const f = fake()
  const send = f.deps.comment
  f.deps.comment = async (postId, text) => {
    await send(postId, text) // Reddit stored it...
    throw new Error('timeout') // ...but the answer never arrived
  }
  assert.equal(
    await handlePost(post(), f.deps),
    'comment failed; replies match the post',
  )
  assert.equal(f.live().length, 1)
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'already handled',
  )
  assert.equal(f.comments.length, 1)
})

test('a failed send is not retried', async () => {
  const f = fake({
    comment: async () => {
      throw new Error('500')
    },
  })
  assert.equal(
    await handlePost(post(), f.deps),
    'comment failed; replies match the post',
  )
  assert.equal(await handlePost(post(), f.deps), 'already handled')
  assert.match(f.logs[0] ?? '', /not retried/)
})

test('a post deleted or edited while the comment is sent: the reply is taken down right after', async () => {
  for (const after of ['gone', post({selftext: 'link edited out'})] as const) {
    const f = fake()
    const send = f.deps.comment
    f.deps.comment = async (postId, text) => {
      const r = await send(postId, text)
      f.posts.set('t3_abc', after)
      return r
    }
    assert.match(
      await handlePost(post(), f.deps),
      /^replied t1_1, then removed 1 reply$/,
    )
    assert.equal(f.live().length, 0)
  }
})

test('deleting the post deletes the reply; an edit removes a reply about a link that is gone', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.posts.set(
    't3_abc',
    post({selftext: 'still https://github.com/octocat/Hello-World'}),
  )
  assert.equal(await handleEdit('t3_abc', f.deps), 'replies match the post')
  assert.equal(f.live().length, 1)
  f.posts.set('t3_abc', post({selftext: 'no links now'}))
  assert.equal(await handleEdit('t3_abc', f.deps), 'removed 1 reply')
  assert.equal(f.live().length, 0)

  const g = fake()
  await handlePost(post(), g.deps)
  g.posts.set('t3_abc', 'gone')
  assert.equal(await handleDelete('t3_abc', g.deps), 'removed 1 reply')
  assert.equal(g.live().length, 0)
})

test('extra replies (should never happen) are reduced to the oldest', async () => {
  const f = fake()
  await f.deps.comment(
    't3_abc',
    formatComment([{ref: {owner: 'octocat', repo: 'Hello-World'}, data}]),
  )
  await f.deps.comment(
    't3_abc',
    formatComment([{ref: {owner: 'octocat', repo: 'Hello-World'}, data}]),
  )
  assert.equal(await reconcile('t3_abc', f.deps), 'removed 1 reply')
  assert.deepEqual(
    f.live().map(c => c.id),
    ['t1_1'],
  )
})

test('when Reddit cannot confirm, the check stays queued (event redelivery + hourly task), then gives up after 30 days', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.deps.now = () => NOW + 3 * 3600_000 // past the send hold
  f.posts.set('t3_abc', 'error')
  await assert.rejects(handleEdit('t3_abc', f.deps)) // an edit needs the post: unsure, so it stays queued
  assert.ok(f.checks.has('t3_abc'))
  f.posts.set('t3_abc', post({selftext: 'no links now'}))
  assert.equal(
    await runChecks(f.deps),
    '1 checked, 0 failed, 0 given up, 0 waiting',
  )
  assert.equal(f.live().length, 0)
  assert.equal(f.checks.size, 0)

  const g = fake()
  g.posts.set('t3_abc', 'error')
  await g.deps.queueCheck('t3_abc')
  assert.equal(
    await runChecks(g.deps),
    '0 checked, 1 failed, 0 given up, 0 waiting',
  )
  g.deps.now = () => NOW + (CHECK_GIVE_UP_DAYS + 1) * 86400_000
  assert.equal(
    await runChecks(g.deps),
    '0 checked, 0 failed, 1 given up, 0 waiting',
  )
})

test('a deletion that fails is retried by the next check', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.posts.set('t3_abc', 'gone')
  const del = f.deps.deleteComment
  f.deps.deleteComment = async () => {
    throw new Error('reddit down')
  }
  await assert.rejects(handleDelete('t3_abc', f.deps))
  f.deps.deleteComment = del
  assert.equal(
    await runChecks(f.deps),
    '1 checked, 0 failed, 0 given up, 0 waiting',
  )
  assert.equal(f.live().length, 0)
})

test('lookups get an abort signal that fires when the budget is spent', async () => {
  let seen: AbortSignal | undefined
  const f = fake()
  f.deps.lookup = async (_o, _r, signal) => {
    seen = signal
    return data
  }
  await handlePost(post(), f.deps)
  assert.ok(seen?.aborted)
})

test('slow lookups stop at the time budget and the reply uses what arrived', async () => {
  let t = NOW
  const text =
    'https://github.com/a/r https://github.com/b/r https://github.com/c/r'
  const f = fake({
    now: () => t,
    lookup: async owner => {
      t += owner === 'a' ? 5_000 : 30_000 // the second lookup uses up the budget
      return {...data, fullName: `${owner}/r`}
    },
  })
  f.posts.set('t3_abc', post({selftext: text}))
  assert.equal(
    await handlePost(post({selftext: text}), f.deps, {manual: true}),
    'replied t1_1',
  )
  assert.match(f.live()[0]?.body ?? '', /a\/r/)
  assert.doesNotMatch(f.live()[0]?.body ?? '', /c\/r/)
})

test('multi-line and blockquoted reference definitions count only when referenced', () => {
  assert.deepEqual(extractRepos('[unused]:\n  https://github.com/x/y'), [])
  assert.deepEqual(extractRepos('> [unused]: https://github.com/x/y'), [])
  assert.deepEqual(
    extractRepos(
      '> see [repo]\n>\n> [repo]:\n>   https://github.com/quoted/ref',
    ),
    [{owner: 'quoted', repo: 'ref'}],
  )
})

test('extractRepos ignores double-backtick code, unclosed fences and reference labels; uses reference destinations', () => {
  assert.deepEqual(extractRepos('``https://github.com/in/code``'), [])
  assert.deepEqual(
    extractRepos('text\n```\nhttps://github.com/never/closed'),
    [],
  )
  assert.deepEqual(
    extractRepos('[github.com/label/only][1]\n\n[1]: https://example.com/x'),
    [],
  )
  assert.deepEqual(
    extractRepos('see [the repo][r]\n\n[r]: https://github.com/real/dest'),
    [{owner: 'real', repo: 'dest'}],
  )
})

test('unused reference definitions are not links', () => {
  assert.deepEqual(
    extractRepos('nothing here\n\n[unused]: https://github.com/never/rendered'),
    [],
  )
  assert.deepEqual(
    extractRepos('[used]\n\n[used]: https://github.com/shortcut/ref'),
    [{owner: 'shortcut', repo: 'ref'}],
  )
})

test('validateCap', () => {
  assert.equal(validateCap(10), undefined)
  for (const bad of [0, 51, 2.5, '10', undefined]) assert.ok(validateCap(bad))
})

test('a removed post (moderators, spam) loses its reply too', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.posts.set('t3_abc', post({removed: true}))
  assert.equal(await handleDelete('t3_abc', f.deps), 'removed 1 reply')
  assert.equal(f.live().length, 0)
})

test('a deletion check keeps its intent even if Reddit still shows the post', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  // the delete event arrived, but reading the post still returns it (eventual consistency)
  assert.equal(await handleDelete('t3_abc', f.deps), 'removed 1 reply')
  assert.equal(f.live().length, 0)
})

test('a send that times out and appears only later is still caught while the hold lasts', async () => {
  const f = fake()
  let late: (() => Promise<void>) | undefined
  f.deps.comment = async (postId, text) => {
    late = async () => {
      f.comments.push({id: 't1_late', postId, body: text, createdAt: NOW + 5})
    }
    throw new Error('timeout')
  }
  assert.equal(
    await handlePost(post(), f.deps),
    'comment failed; replies match the post',
  )
  assert.ok(f.checks.has('t3_abc'))
  await late?.() // the reply shows up after the first check
  f.posts.set('t3_abc', 'gone') // and the post gets deleted
  assert.match(await runChecks(f.deps), /^1 checked/)
  assert.equal(f.live().length, 0)
})

test('finishing an older check never removes a newer one', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  const gen = await f.deps.queueCheck('t3_abc')
  const newer = await f.deps.queueCheck('t3_abc', {deleted: true}) // a delete arrives meanwhile
  await f.deps.finishCheck('t3_abc', gen)
  assert.equal(f.checks.get('t3_abc')?.gen, newer)
  assert.equal(f.checks.get('t3_abc')?.deleted, true)
})

test('a cut-short comment listing keeps the check queued and blocks a new reply', async () => {
  const f = fake()
  f.listingComplete.value = false
  assert.equal(
    await handlePost(post(), f.deps),
    'could not check for an existing reply',
  )
  assert.equal(f.comments.length, 0)
  f.listingComplete.value = true
  await handlePost(post(), f.deps)
  f.listingComplete.value = false
  f.posts.set('t3_abc', 'gone')
  await assert.rejects(handleDelete('t3_abc', f.deps))
  assert.ok(f.checks.has('t3_abc'))
})

test('with the marker gone, an existing reply on Reddit still prevents a second one', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.store.delete('reply:t3_abc')
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'already replied',
  )
  assert.equal(f.live().length, 1)
})

test('a renamed repository: the reply links the name the post used and stays', async () => {
  const f = fake({
    lookup: async () => ({
      ...data,
      fullName: 'new-owner/New-Name',
      firstCommit: {
        sha: 'a'.repeat(40),
        date: '2020-01-01T00:00:00Z',
        message: '',
        url: `https://github.com/new-owner/New-Name/commit/${'a'.repeat(40)}`,
      },
    }),
  })
  await handlePost(post(), f.deps)
  assert.match(
    f.live()[0]?.body ?? '',
    /\[octocat\/Hello-World\]\(https:\/\/github.com\/octocat\/Hello-World\) \(now new-owner\/New-Name\)/,
  )
  assert.ok(f.live()[0]?.body.includes(`${base}/commit/${'a'.repeat(40)}`))
  assert.equal(await handleEdit('t3_abc', f.deps), 'replies match the post')
  assert.equal(f.live().length, 1)
})

test('scheduled checks keep the first queue date, drop old ones, and run in small batches', async () => {
  const f = fake()
  for (let i = 0; i < CHECKS_PER_RUN + 5; i++) {
    f.posts.set(`t3_${i}`, post({id: `t3_${i}`}))
    await f.deps.queueCheck(`t3_${i}`)
  }
  const first = f.checks.get('t3_0')?.since
  await f.deps.queueCheck('t3_0') // a repeated event doesn't reset the date
  assert.equal(f.checks.get('t3_0')?.since, first)
  assert.match(
    await runChecks(f.deps),
    new RegExp(`^${CHECKS_PER_RUN} checked, 0 failed, 0 given up, 5 waiting$`),
  )
  f.posts.set('t3_old', 'error')
  f.checks.set('t3_old', {
    since: NOW - (CHECK_GIVE_UP_DAYS + 1) * 86400_000,
    deleted: false,
    holdUntil: 0,
    gen: 'x',
    tried: 0,
  })
  assert.match(await runChecks(f.deps), /1 given up/)
  assert.equal(f.checks.has('t3_old'), false)
})

test('a deletion removes the replies without reading the post (Reddit may not return it)', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.posts.set('t3_abc', 'error')
  assert.equal(await handleDelete('t3_abc', f.deps), 'removed 1 reply')
  assert.equal(f.live().length, 0)
})

test('after a rate-limit error no further lookups run for the post', async () => {
  const looked: string[] = []
  const f = fake({
    lookup: async owner => {
      looked.push(owner)
      throw Object.assign(new Error('403'), {rateLimited: true})
    },
  })
  const text =
    'https://github.com/a/r https://github.com/b/r https://github.com/c/r'
  assert.equal(
    await handlePost(post({selftext: text}), f.deps),
    'no repository could be looked up',
  )
  assert.deepEqual(looked, ['a'])
})
