import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  type Deps,
  extractRepos,
  formatComment,
  handlePost,
  type Post,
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
  authorName: 'alice',
  ...over,
})

function fake(over: Partial<Deps> = {}) {
  const store = new Map<string, number | string>()
  const sent: {postId: string; text: string}[] = []
  const logs: string[] = []
  const deps: Deps = {
    incr: async key => {
      const n = Number(store.get(key) ?? 0) + 1
      store.set(key, n)
      return n
    },
    expire: async () => {},
    setValue: async (key, value) => {
      store.set(key, value)
    },
    lookup: async () => data,
    comment: async (postId, text) => {
      sent.push({postId, text})
      return {id: 't1_new'}
    },
    appName: 'repo-age',
    autoReply: true,
    dailyCap: 2,
    now: () => NOW,
    log: msg => logs.push(msg),
    ...over,
  }
  return {deps, store, sent, logs}
}

test('extractRepos: exact github.com host only, reserved paths and duplicates skipped', () => {
  const t =
    'Check [this](https://github.com/Kheopsian/Hydranos) and github.com/foo/bar.git, again https://www.github.com/kheopsian/hydranos/tree/main and https://github.com/topics/rust https://github.com/a/b.'
  assert.deepEqual(extractRepos(t), [
    {owner: 'Kheopsian', repo: 'Hydranos'},
    {owner: 'foo', repo: 'bar'},
    {owner: 'a', repo: 'b'},
  ])
  assert.deepEqual(
    extractRepos(
      'https://notgithub.com/a/b https://gist.github.com/a/b https://example.com/github.com/foo/bar user@github.com/a/b',
    ),
    [],
  )
  assert.equal(
    extractRepos(
      'https://github.com/a/1 https://github.com/a/2 https://github.com/a/3 https://github.com/a/4',
    ).length,
    3,
  )
})

test('formatComment: table, escaped names, older-history note, plain disclosure', () => {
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
})

test('replies once to a text post with a GitHub link', async () => {
  const f = fake()
  assert.equal(await handlePost(post(), f.deps), 'replied t1_new')
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0]?.postId, 't3_abc')
  assert.equal(f.store.get('comment:t3_abc'), 't1_new')
  // a second delivery of the same trigger, or a mod-menu press, does nothing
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
  assert.deepEqual(results.sort(), ['already handled', 'replied t1_new'])
  assert.equal(f.sent.length, 1)
})

test('skips link posts, removed posts, own posts and posts without repositories', async () => {
  const f = fake()
  assert.equal(
    await handlePost(post({isSelf: false}), f.deps),
    'not a text post',
  )
  assert.equal(await handlePost(post({spam: true}), f.deps), 'removed or spam')
  assert.equal(
    await handlePost(post({authorName: 'Repo-Age'}), f.deps),
    'own post',
  )
  assert.equal(
    await handlePost(post({selftext: 'no links'}), f.deps),
    'no GitHub repositories linked',
  )
  assert.equal(await handlePost(post({id: 't1_x'}), f.deps), 'not a post')
  assert.equal(f.sent.length, 0)
})

test('the daily cap applies to automatic replies, not to the mod menu', async () => {
  const f = fake({dailyCap: 1})
  assert.equal(await handlePost(post({id: 't3_1'}), f.deps), 'replied t1_new')
  assert.equal(
    await handlePost(post({id: 't3_2'}), f.deps),
    'daily cap of 1 reached',
  )
  assert.equal(
    await handlePost(post({id: 't3_3'}), f.deps, {manual: true}),
    'replied t1_new',
  )
  assert.equal(f.sent.length, 2)
})

test('automatic replies switched off: only the mod menu replies', async () => {
  const f = fake({autoReply: false})
  assert.equal(await handlePost(post(), f.deps), 'automatic replies are off')
  assert.equal(
    await handlePost(post(), f.deps, {manual: true}),
    'replied t1_new',
  )
})

test('a failed comment is logged and never retried', async () => {
  const f = fake({
    comment: async () => {
      throw new Error('timeout')
    },
  })
  assert.equal(await handlePost(post(), f.deps), 'comment failed')
  assert.match(f.logs[0] ?? '', /not retried/)
  f.deps.comment = async () => ({id: 't1_late'})
  assert.equal(await handlePost(post(), f.deps), 'already handled')
})

test('failed lookups: no reply when nothing could be looked up', async () => {
  const f = fake({
    lookup: async () => {
      throw new Error('404')
    },
  })
  assert.equal(
    await handlePost(post(), f.deps),
    'no repository could be looked up',
  )
  assert.equal(f.sent.length, 0)
})

test('validateCap', () => {
  assert.equal(validateCap(10), undefined)
  for (const bad of [0, 51, 2.5, '10', undefined]) assert.ok(validateCap(bad))
})
