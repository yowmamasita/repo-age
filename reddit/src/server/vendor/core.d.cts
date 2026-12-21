// Types for vendor/core.cjs, a copy of ../../../../src/core.js made by the repository's `npm run build`.
export type FirstCommit = {
  sha: string
  date: string
  message: string
  url: string
}
export type RepoData = {
  fullName: string
  fetchedAt?: string
  createdAt: string | null
  pushedAt: string | null
  defaultBranch: string | null
  commitCount: number | null
  empty: boolean
  incomplete: boolean
  firstCommit: FirstCommit | null
}
export type Platform = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  token(): Promise<string>
  fetch?: typeof fetch
}
declare const RepoAge: {
  lookup(
    owner: string,
    repo: string,
    platform: Platform,
    options?: {
      retryDelays?: number[]
      fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>
    },
  ): Promise<RepoData>
  formatAge(from: string | Date, now?: Date): string
  tokenTag(token: string): string
  commitRate(count: number, since: string, now?: Date): string | null
}
export default RepoAge
