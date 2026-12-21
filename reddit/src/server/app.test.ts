import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  type Deps,
  extractRepos,
  formatComment,
  handleDelete,
  handleEdit,
  handlePost,
  MEMORY_DAYS,
  type Post,
  runCleanups,
  validateCap,
} from './app.ts'
import type {RepoData} from './vendor/core.cjs'

const NOW = Date.parse('2026-12-21T04:00:00Z')
const data: RepoData = {
  fullName: 'octocat/Hello-World',
  createdAt: '2011-01-26T19:01:12Z',
  pushedAt: null,
  defaultBranch: 'master',
  commitCount: 3,
  empty: false,
  incomplete: false,
  firstCommit: {sha: 'x', date: '2011-01-26T19:06:43Z', message: 'm', url: 'u'},
}
const post = (over: Partial<Post> = {}): Post => ({
  id: 't3_abc',
  isSelf: true,
  selftext: 'see https://github.com/octocat/Hello-World',
  createdAt: NOW - 60_000,
  authorName: 'alice',
  ...over,
})

function fake(over: Partial<Deps> = {}) {
  const store = new Map<string, string>()
  const sent: {postId: string; text: string}[] = []
  const deleted: string[] = []
  const forgotten: string[] = []
  const logs: string[] = []
  const cleanups = new Map<string, string>()
  let n = 0
  const deps: Deps = {
    reserve: async (key, value) => {
      if (store.has(key)) return false
      store.set(key, value)
      return true
    },
    deleteKey: async key => {
      store.delete(key)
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
    forgetRepo: async ref => {
      forgotten.push(`${ref.owner}/${ref.repo}`)
    },
    recheck: async id => post({id}),
    comment: async (postId, text) => {
      sent.push({postId, text})
      n += 1
      return {id: `t1_${n}`}
    },
    deleteComment: async id => {
      deleted.push(id)
    },
    queueCleanup: async (postId, commentId) => {
      cleanups.set(postId, commentId)
    },
    dropCleanup: async postId => {
      cleanups.delete(postId)
    },
    pendingCleanups: async () => Object.fromEntries(cleanups),
    appName: 'repo-age',
    autoReply: true,
    dailyCap: 2,
    now: () => NOW,
    log: msg => logs.push(msg),
    ...over,
  }
  return {deps, store, sent, deleted, forgotten, logs, cleanups}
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

test('formatComment: table, escaped names, older-history note, no links besides repositories', () => {
  const t = formatComment(
    [
      {ref: {owner: 'octocat', repo: 'Hello-World'}, data},
      {
        ref: {owner: 'o', repo: 'my_repo'},
        data: {
          ...data,
          fullName: 'o/my_repo',
          createdAt: '2026-01-01T00:00:00Z',
          firstCommit: {
            sha: 'y',
            date: '2020-01-01T00:00:00Z',
            message: 'm',
            url: 'u',
          },
        },
      },
      {
        ref: {owner: 'big', repo: 'x'},
        data: {
          ...data,
          fullName: 'big/x',
          createdAt: '2020-01-01T00:00:00Z',
          incomplete: true,
          firstCommit: null,
        },
      },
    ],
    new Date(NOW),
  )
  assert.match(
    t,
    /\| \[octocat\/Hello-World\]\(https:\/\/github.com\/octocat\/Hello-World\) \| 2011-01-26 \| 15 y 10 mo \| 2011-01-26 \| 3 \|/,
  )
  assert.match(t, /\[o\/my\\_repo\]/)
  assert.match(t, /\(history is older\)/)
  assert.match(t, /not available \| 6 y 11 mo on GitHub/)
  assert.match(t, /moderators installed\. Age is one signal, not a verdict/)
  const links = [...t.matchAll(/\]\((https?:[^)]+)\)/g)].map(m => m[1])
  assert.ok(links.every(l => l?.startsWith('https://github.com/')))
  assert.doesNotMatch(t, /repo-age/)
})

test('replies once, books before sending, and counts toward the daily cap', async () => {
  const f = fake()
  let bookedFirst = false
  f.deps.comment = async (postId, text) => {
    bookedFirst = f.store.has(`reply:${postId}`)
    f.sent.push({postId, text})
    return {id: 't1_new'}
  }
  assert.equal(await handlePost(post(), f.deps), 'replied t1_new')
  assert.ok(bookedFirst)
  assert.deepEqual(JSON.parse(f.store.get('reply:t3_abc') ?? '{}'), {
    commentId: 't1_new',
    repos: ['octocat/Hello-World'],
  })
  assert.equal(f.store.get('count:2026-12-21'), '1')
  assert.ok(f.store.get('map:t3_abc') === 't1_new')
  assert.equal(await handlePost(post(), f.deps), 'already handled')
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'already handled',
  )
  assert.equal(f.sent.length, 1)
})

test('two deliveries at the same time still reply once', async () => {
  const f = fake()
  const results = await Promise.all([
    handlePost(post(), f.deps),
    handlePost(post(), f.deps),
  ])
  assert.deepEqual(results.sort(), ['already handled', 'replied t1_1'])
  assert.equal(f.store.get('count:2026-12-21'), '1') // the loser gave its cap slot back
  assert.equal(f.sent.length, 1)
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
  assert.equal(f.sent.length, 0)
})

test('a post removed or deleted while looking up is not answered, and can be answered later', async () => {
  const f = fake({recheck: async id => post({id, removed: true})})
  assert.equal(await handlePost(post(), f.deps), 'removed, locked or archived')
  const g = fake({recheck: async () => undefined})
  assert.equal(await handlePost(post(), g.deps), 'deleted')
  assert.equal(f.sent.length + g.sent.length, 0)
  assert.equal(f.store.has('reply:t3_abc'), false)
})

test('the daily cap applies to automatic replies; a capped post can still be answered from the mod menu', async () => {
  const f = fake({dailyCap: 1})
  assert.equal(await handlePost(post({id: 't3_1'}), f.deps), 'replied t1_1')
  assert.equal(
    await handlePost(post({id: 't3_2'}), f.deps),
    'daily cap of 1 reached',
  )
  assert.equal(
    await handlePost(post({id: 't3_2'}), f.deps, {manual: true}),
    'replied t1_2',
  )
  assert.equal(f.store.get('count:2026-12-21'), '1') // manual replies don't count
})

test('automatic replies switched off: only the mod menu replies', async () => {
  const f = fake({autoReply: false})
  assert.equal(await handlePost(post(), f.deps), 'automatic replies are off')
  assert.equal(await handlePost(post(), f.deps, {manual: true}), 'replied t1_1')
})

test('a failed comment is logged without details and never retried', async () => {
  const f = fake({
    comment: async () => {
      throw new Error('timeout for octocat/Hello-World')
    },
  })
  assert.equal(await handlePost(post(), f.deps), 'comment failed')
  assert.equal(f.logs[0], 'post t3_abc: comment failed (not retried)')
  f.deps.comment = async () => ({id: 't1_late'})
  assert.equal(await handlePost(post(), f.deps), 'already handled')
})

test('failed lookups leave nothing booked so the post can be tried again; nothing is counted', async () => {
  const f = fake({
    lookup: async () => {
      throw new Error('404')
    },
  })
  assert.equal(
    await handlePost(post(), f.deps),
    'no repository could be looked up',
  )
  assert.equal(f.store.has('reply:t3_abc'), false)
  assert.equal(f.store.get('count:2026-12-21'), undefined)
  f.deps.lookup = async () => data
  assert.equal(await handlePost(post(), f.deps, {manual: true}), 'replied t1_1')
})

test('slow lookups stop at the time budget and the reply uses what arrived', async () => {
  let t = NOW
  const f = fake({
    now: () => t,
    lookup: async owner => {
      t += owner === 'a' ? 5_000 : 30_000 // the second lookup uses up the budget
      return {...data, fullName: `${owner}/r`}
    },
    recheck: async id =>
      post({
        id,
        selftext:
          'https://github.com/a/r https://github.com/b/r https://github.com/c/r',
      }),
  })
  const r = await handlePost(
    post({
      selftext:
        'https://github.com/a/r https://github.com/b/r https://github.com/c/r',
    }),
    f.deps,
    {manual: true},
  )
  assert.equal(r, 'replied t1_1')
  assert.match(f.sent[0]?.text ?? '', /a\/r/)
  assert.doesNotMatch(f.sent[0]?.text ?? '', /c\/r/)
})

test('deleting the post deletes the reply and forgets the repositories', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  assert.equal(await handleDelete('t3_abc', f.deps), 'reply deleted')
  assert.deepEqual(f.deleted, ['t1_1'])
  assert.deepEqual(JSON.parse(f.store.get('reply:t3_abc') ?? '{}'), {
    commentId: 't1_1',
    repos: [],
  })
  assert.deepEqual(f.forgotten, ['octocat/hello-world'])
  assert.equal(f.store.has('looked:t3_abc'), false)
  assert.equal(f.store.has('map:t3_abc'), false)
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'already handled',
  )
  assert.equal(await handleDelete('t3_other', f.deps), 'nothing to clean up')
})

test('an edit that drops the linked repositories deletes the reply; other edits keep it', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  assert.equal(
    await handleEdit(
      post({
        selftext: 'still https://github.com/octocat/Hello-World and more text',
      }),
      f.deps,
    ),
    'still accurate',
  )
  assert.equal(
    await handleEdit(post({selftext: 'link removed'}), f.deps),
    'reply deleted after edit',
  )
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('validateCap', () => {
  assert.equal(validateCap(10), undefined)
  for (const bad of [0, 51, 2.5, '10', undefined]) assert.ok(validateCap(bad))
})

test('two deliveries one after the other still reply once', async () => {
  const f = fake()
  // the second delivery read "no reply yet" before the first one finished
  let release: () => void = () => {}
  const gate = new Promise<void>(r => {
    release = r
  })
  const slowLookup = f.deps.lookup
  f.deps.lookup = async (o, r, signal) => {
    await gate
    return slowLookup(o, r, signal)
  }
  const first = handlePost(post(), f.deps)
  const second = handlePost(post(), f.deps)
  release()
  assert.deepEqual((await Promise.all([first, second])).sort(), [
    'already handled',
    'replied t1_1',
  ])
  assert.equal(f.sent.length, 1)
})

test('a post edited to drop a link during the lookup gets a reply only about what it still links', async () => {
  const f = fake({
    recheck: async id =>
      post({id, selftext: 'now only https://github.com/b/r'}),
    lookup: async owner => ({...data, fullName: `${owner}/r`}),
  })
  assert.equal(
    await handlePost(
      post({selftext: 'https://github.com/a/r https://github.com/b/r'}),
      f.deps,
    ),
    'replied t1_1',
  )
  assert.match(f.sent[0]?.text ?? '', /b\/r/)
  assert.doesNotMatch(f.sent[0]?.text ?? '', /a\/r/)
  const g = fake({
    recheck: async id => post({id, selftext: 'no links any more'}),
  })
  assert.equal(await handlePost(post(), g.deps), 'links removed by an edit')
  assert.equal(g.sent.length, 0)
})

test('a post deleted while the comment is being sent gets its reply removed', async () => {
  const f = fake()
  f.deps.comment = async (postId, text) => {
    await handleDelete(postId, f.deps) // the delete event lands mid-submission
    f.sent.push({postId, text})
    return {id: 't1_late'}
  }
  assert.equal(
    await handlePost(post(), f.deps),
    'post was deleted meanwhile; reply removed',
  )
  assert.deepEqual(f.deleted, ['t1_late'])
  assert.deepEqual(JSON.parse(f.store.get('reply:t3_abc') ?? '{}'), {
    commentId: 't1_late',
    repos: [],
  })
})

test('a deletion whose comment removal fails throws (so it is redelivered) but already erased the names', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.deps.deleteComment = async () => {
    throw new Error('reddit down')
  }
  await assert.rejects(handleDelete('t3_abc', f.deps))
  assert.deepEqual(JSON.parse(f.store.get('reply:t3_abc') ?? '{}').repos, [])
  f.deps.deleteComment = async id => {
    f.deleted.push(id)
  }
  assert.equal(await handleDelete('t3_abc', f.deps), 'reply deleted')
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('after the 30-day record expires, deleting the post still removes the reply', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.store.delete('reply:t3_abc') // only the long-lived post -> comment map is left
  assert.equal(await handleDelete('t3_abc', f.deps), 'reply deleted')
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('deleting a post that was never answered drops the cached GitHub results for its links', async () => {
  const f = fake({
    lookup: async () => {
      throw new Error('404')
    },
  })
  await handlePost(post(), f.deps)
  assert.equal(await handleDelete('t3_abc', f.deps), 'nothing to clean up')
  assert.deepEqual(f.forgotten, ['octocat/hello-world'])
})

test('the daily cap holds under concurrency', async () => {
  const f = fake({dailyCap: 1})
  const results = await Promise.all([
    handlePost(post({id: 't3_1'}), f.deps),
    handlePost(post({id: 't3_2'}), f.deps),
  ])
  assert.deepEqual(results.sort(), ['daily cap of 1 reached', 'replied t1_1'])
  assert.equal(f.sent.length, 1)
  assert.equal(f.store.get('count:2026-12-21'), '1')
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

test('an edit during submission is caught by the check after sending', async () => {
  let reads = 0
  const f = fake({
    recheck: async id => {
      reads += 1 // the first read is before sending, the second after
      return post({
        id,
        selftext:
          reads === 1
            ? 'https://github.com/octocat/Hello-World'
            : 'link edited out',
      })
    },
  })
  // the edit event itself arrives while the comment is pending
  const sent = f.deps.comment
  f.deps.comment = async (postId, text) => {
    assert.match(
      await handleEdit(post({selftext: 'link edited out'}), f.deps),
      /still being sent/,
    )
    return sent(postId, text)
  }
  assert.equal(
    await handlePost(post(), f.deps),
    'post was edited meanwhile; reply removed',
  )
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('a failed edit cleanup stays queued; the next event or the scheduled cleanup finishes it', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  const ok = f.deps.deleteComment
  f.deps.deleteComment = async () => {
    throw new Error('reddit down')
  }
  await assert.rejects(handleEdit(post({selftext: 'no links'}), f.deps))
  assert.equal(f.cleanups.get('t3_abc'), 't1_1')
  assert.deepEqual(JSON.parse(f.store.get('reply:t3_abc') ?? '{}').repos, []) // names erased anyway
  f.deps.deleteComment = ok
  assert.equal(
    await runCleanups(f.deps),
    '1 reply deletions done, 0 still pending',
  )
  assert.equal(f.cleanups.size, 0)
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('a redelivered edit retries a queued deletion', async () => {
  const f = fake()
  await handlePost(post(), f.deps)
  f.cleanups.set('t3_abc', 't1_1')
  assert.equal(
    await handleEdit(post({selftext: 'anything'}), f.deps),
    'queued reply deleted',
  )
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('if the post -> comment record cannot be saved, the reply is taken down', async () => {
  const f = fake()
  const set = f.deps.setValue
  f.deps.setValue = async (key, value, seconds) => {
    if (key.startsWith('map:')) throw new Error('redis down')
    return set(key, value, seconds)
  }
  assert.equal(
    await handlePost(post(), f.deps),
    'reply removed: its record could not be saved',
  )
  assert.deepEqual(f.deleted, ['t1_1'])
})

test('lookups are aborted at the budget, and a deletion during lookups drops their cached results', async () => {
  let seenSignal: AbortSignal | undefined
  const f = fake()
  f.deps.lookup = async (_o, _r, signal) => {
    seenSignal = signal
    await handleDelete('t3_abc', f.deps) // the post is deleted while we look things up
    return data
  }
  assert.equal(await handlePost(post(), f.deps), 'deleted')
  assert.ok(seenSignal?.aborted) // nothing still running may write to the cache later
  assert.deepEqual(f.forgotten.sort(), [
    'octocat/hello-world',
    'octocat/hello-world',
  ])
  assert.equal(f.sent.length, 0)
})

test('an edit drops cached results for repositories the post no longer links', async () => {
  const f = fake({lookup: async owner => ({...data, fullName: `${owner}/r`})})
  f.store.set('looked:t3_abc', JSON.stringify(['a/r', 'b/r']))
  await handleEdit(post({selftext: 'only https://github.com/b/r now'}), f.deps)
  assert.deepEqual(f.forgotten, ['a/r'])
  assert.deepEqual(JSON.parse(f.store.get('looked:t3_abc') ?? '[]'), ['b/r'])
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
