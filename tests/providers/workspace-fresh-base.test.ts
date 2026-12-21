/**
 * A default git workspace starts from the newest copy of its repository on the host, at its
 * mainline (workspace-fresh-base.ts, wired into workspace-core.ts gitCreate as `fresh: true`).
 *
 * 2026-12-21: a task's folder was a clone an old task move left on a 2026-10-30 task branch; its
 * default workspace was a worktree of that clone's HEAD, seven weeks behind the main of the
 * host's own checkout of the same repository. Real git in one temp ROOT (workspace-core-fixture.ts
 * machine safety); commit times are set per commit so "newer" never depends on the clock.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { workspaceCoreFixture } from './workspace-core-fixture.js'
import { pickFreshBase, freshRepoKey, RECENT_WORK_DAYS, type FreshAnchor, type FreshCopy } from '../../src/providers/workspace-fresh-base.js'

const { ROOT, inTemp, makeCore, createGit, cleanup } = workspaceCoreFixture('walnut-ws-fresh-')
afterAll(cleanup)

const DAY = 86_400
const T0 = 1_790_000_000

/** git in `cwd` (inside ROOT), with the committer and author time `at` (epoch seconds) when given. */
function g(cwd: string, args: string[], at?: number): string {
  inTemp(cwd)
  const env: Record<string, string | undefined> = { ...process.env, HOME: path.join(ROOT, 'home'), GIT_DIR: undefined, GIT_WORK_TREE: undefined }
  if (at !== undefined) { env.GIT_COMMITTER_DATE = `${at} +0000`; env.GIT_AUTHOR_DATE = `${at} +0000` }
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: env as NodeJS.ProcessEnv }).trim()
}

function commit(dir: string, file: string, at: number): string {
  fs.writeFileSync(path.join(dir, file), `${file} ${at}\n`)
  g(dir, ['add', '.'])
  g(dir, ['commit', '-qm', `${file} at ${at}`], at)
  return g(dir, ['rev-parse', 'HEAD'])
}

let seq = 0
/** A bare "origin" with one commit on main, and its URL. */
function origin(): string {
  const dir = inTemp(path.join(ROOT, 'remotes', `o${++seq}.git`))
  fs.mkdirSync(dir, { recursive: true })
  g(dir, ['init', '-q', '--bare'])
  const seed = inTemp(path.join(ROOT, 'seed', `s${seq}`))
  fs.mkdirSync(seed, { recursive: true })
  g(seed, ['init', '-q'])
  commit(seed, 'a.txt', T0)
  g(seed, ['push', '-q', dir, 'main'])
  return dir
}

function cloneOf(url: string, name: string): string {
  const dir = inTemp(path.join(ROOT, 'clones', `${name}-${++seq}`))
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  g(path.dirname(dir), ['clone', '-q', url, dir])
  return dir
}

const headOf = (dir: string, ref = 'HEAD') => g(dir, ['rev-parse', ref])
const ready = (job: Record<string, unknown>) => {
  expect(job.state, JSON.stringify(job)).toBe('done')
  return job.result as { root: string; sourceRepo: string; baseRef: { sha: string; name?: string }; fresh?: { why: string; from: string } }
}

describe('pickFreshBase (pure)', () => {
  const ml = (sha: string, at: number, ref = 'main', rank = at) => ({ ref, sha, at, rank })
  const anchor = (over: Partial<FreshAnchor> = {}): FreshAnchor => ({
    mainTop: '/a', key: 'https://example.invalid/r', mainline: ml('m1', 100), head: 'h1', headAt: 90, headOnMainline: false, headOwnWork: false, ...over,
  })
  const copy = (over: Partial<FreshCopy> = {}): FreshCopy => ({ mainTop: '/b', key: 'https://example.invalid/r', mainline: ml('m2', 200), ...over })
  // Long after every commit above: none of them is recent work.
  const NOW = 100 * DAY
  const pick = (a: FreshAnchor, s: FreshCopy[], now = NOW) => pickFreshBase(a, s, now)

  it('recent commits of its own on HEAD are work in progress: kept, whatever is newer elsewhere (a feature branch, a lead\'s copy)', () => {
    const recent = NOW - 2 * DAY
    expect(pick(anchor({ headOwnWork: true, headAt: recent }), [copy({ mainline: ml('m2', NOW - DAY) })])).toEqual({ mainTop: '/a', sha: 'h1', why: 'work' })
    expect(pick(anchor({ headOwnWork: true, headOnMainline: true, headAt: recent }), [copy({ mainline: ml('m2', NOW) })]).why).toBe('work')
    // The same branch, its last commit older than the window: an old branch gives way.
    const old = NOW - (RECENT_WORK_DAYS + 1) * DAY
    expect(pick(anchor({ headOwnWork: true, headAt: old, mainline: ml('m1', old) }), [copy({ mainline: ml('m2', NOW - DAY) })]).why).toBe('sibling')
    expect(pick(anchor({ headOwnWork: true, headAt: old, mainline: ml('m1', old + DAY) }), []).why).toBe('mainline')
  })

  it('a newer sibling of the same repository wins, at its mainline', () => {
    expect(pick(anchor(), [copy()])).toEqual({ mainTop: '/b', sha: 'm2', ref: 'main', why: 'sibling' })
  })
  it('the newest of several siblings wins', () => {
    expect(pick(anchor(), [copy({ mainTop: '/b', mainline: ml('m2', 200) }), copy({ mainTop: '/c', mainline: ml('m3', 300) })]).mainTop).toBe('/c')
  })
  it('an older or equally old sibling never wins', () => {
    expect(pick(anchor(), [copy({ mainline: ml('m2', 100) })]).why).toBe('mainline')
    expect(pick(anchor(), [copy({ mainline: ml('m2', 50) })]).why).toBe('mainline')
  })
  it('copies are ranked by their local main, never by what a fetch brought', () => {
    // The stale clone fetched the remote's newer, tree-identical commits; the real checkout's own main is newer than its local main.
    expect(pick(anchor({ mainline: ml('o1', 500, 'origin/main', 100) }), [copy({ mainline: ml('m2', 200) })]).why).toBe('sibling')
    expect(pick(anchor(), [copy({ mainline: ml('o2', 500, 'origin/main', 90) })]).why).toBe('mainline')
  })
  it('a branch built on the mainline ranks the anchor by its own newest commit', () => {
    expect(pick(anchor({ headOnMainline: true, headAt: 300 }), [copy({ mainline: ml('m2', 200) })]).why).toBe('head')
  })
  it('a sibling of another repository, one with no mainline, and the anchor itself never win', () => {
    expect(pick(anchor(), [copy({ key: 'https://example.invalid/other' }), copy({ mainline: null }), copy({ mainTop: '/a' })]).why).toBe('mainline')
  })
  it('a repository with no remote takes no sibling', () => {
    expect(pick(anchor({ key: null }), [copy({ key: null })]).mainTop).toBe('/a')
  })
  it('HEAD built on the mainline is kept; an old branch starts from the mainline', () => {
    expect(pick(anchor({ headOnMainline: true }), [])).toEqual({ mainTop: '/a', sha: 'h1', why: 'head' })
    expect(pick(anchor(), [])).toEqual({ mainTop: '/a', sha: 'm1', ref: 'main', why: 'mainline' })
  })
  it('no mainline keeps HEAD; a sibling must be newer than HEAD then', () => {
    expect(pick(anchor({ mainline: null }), [])).toEqual({ mainTop: '/a', sha: 'h1', why: 'no-mainline' })
    expect(pick(anchor({ mainline: null }), [copy({ mainline: ml('m2', 80) })]).why).toBe('no-mainline')
    expect(pick(anchor({ mainline: null }), [copy({ mainline: ml('m2', 95) })]).why).toBe('sibling')
  })
  it('a remote URL names one repository however it is spelled', () => {
    expect(freshRepoKey('https://github.com/Acme/Marina.git')).toBe(freshRepoKey('https://github.com/acme/marina'))
    expect(freshRepoKey('https://user:tok@github.com/acme/marina.git')).toBe('github.com/acme/marina')
    expect(freshRepoKey('git@github.com:acme/marina.git')).toBe(freshRepoKey('https://github.com/acme/marina'))
    expect(freshRepoKey('ssh://git@github.com:22/acme/marina')).toBe(freshRepoKey('https://github.com/acme/marina'))
    expect(freshRepoKey('https://github.com/acme/other')).not.toBe(freshRepoKey('https://github.com/acme/marina'))
    expect(freshRepoKey('')).toBeNull()
  })
})

describe('gitCreate with fresh: true (real git)', () => {
  const core = makeCore()

  it('the incident: a stale clone on an old task branch starts from the host\'s newer checkout of the same repository', async () => {
    const url = origin()
    // The stale clone: an old task branch, never fetched since.
    const stale = cloneOf(url, 'stale-clone')
    g(stale, ['checkout', '-qb', 'wt/old-task'])
    commit(stale, 'old.txt', T0 + DAY)
    // The checkout everything runs from: main moved on (local commits a land made).
    const real = cloneOf(url, 'main-checkout')
    const tip = commit(real, 'new.txt', T0 + 50 * DAY)
    // The remote got other, tree-identical commits later, and the stale clone fetched them.
    const pusher = cloneOf(url, 'pusher')
    commit(pusher, 'new.txt', T0 + 60 * DAY)
    g(pusher, ['push', '-q', 'origin', 'main'])
    g(stale, ['fetch', '-q', 'origin'])
    // Another repository and a Walnut worktree in the list: never picked.
    const other = cloneOf(origin(), 'other')
    commit(other, 'z.txt', T0 + 90 * DAY)
    const r = ready(await createGit(core, stale, 'fresh-incident', { fresh: true, siblings: [other, real, '/nonexistent/x', 'relative/x'] }))
    expect(r.sourceRepo).toBe(real)
    expect(r.baseRef).toEqual({ sha: tip, name: 'main' })
    expect(r.fresh).toMatchObject({ why: 'sibling', from: real })
    expect(headOf(r.root)).toBe(tip)
    // The worktree belongs to the fresh checkout; the stale clone is untouched.
    expect(g(real, ['worktree', 'list'])).toContain(r.root)
    expect(g(stale, ['worktree', 'list'])).not.toContain(r.root)
    expect(g(stale, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('wt/old-task')
  })

  it('an old branch with no fresher sibling starts from its own main, not its HEAD', async () => {
    const url = origin()
    const dir = cloneOf(url, 'oldbranch')
    const main = commit(dir, 'm.txt', T0 + 10 * DAY)
    g(dir, ['checkout', '-qb', 'feature', 'HEAD~1'])
    commit(dir, 'f.txt', T0 + 2 * DAY)
    const r = ready(await createGit(core, dir, 'fresh-oldbranch', { fresh: true, siblings: [] }))
    expect(r.baseRef).toEqual({ sha: main, name: 'main' })
    expect(r.fresh?.why).toBe('mainline')
  })

  it('a branch built on current main keeps its own commits (a lead\'s working copy)', async () => {
    const url = origin()
    const dir = cloneOf(url, 'lead')
    g(dir, ['checkout', '-qb', 'lead-work'])
    const head = commit(dir, 'l.txt', T0 + 3 * DAY)
    const r = ready(await createGit(core, dir, 'fresh-lead', { fresh: true }))
    expect(r.baseRef).toEqual({ sha: head, name: 'lead-work' })
    expect(r.fresh?.why).toBe('head')
  })

  it('a fetched origin/main ahead of the local main is the mainline', async () => {
    const url = origin()
    const pusher = cloneOf(url, 'pusher')
    const ahead = commit(pusher, 'p.txt', T0 + 20 * DAY)
    g(pusher, ['push', '-q', 'origin', 'main'])
    const dir = cloneOf(url, 'behind')
    g(dir, ['reset', '-q', '--hard', 'HEAD~1'])
    g(dir, ['checkout', '-qb', 'old'])
    const r = ready(await createGit(core, dir, 'fresh-tracking', { fresh: true }))
    expect(r.baseRef).toEqual({ sha: ahead, name: 'origin/main' })
  })

  it('a sibling inside the worktrees folder is never a copy to start from', async () => {
    const url = origin()
    const dir = cloneOf(url, 'wtsib')
    const first = ready(await createGit(core, dir, 'fresh-wt-a', { fresh: true }))
    commit(first.root, 'w.txt', T0 + 80 * DAY)
    const r = ready(await createGit(core, dir, 'fresh-wt-b', { fresh: true, siblings: [first.root] }))
    expect(r.sourceRepo).toBe(dir)
  })

  it('a feature branch committed today on yesterday\'s main keeps its commits, though main moved on (review case A)', async () => {
    const url = origin()
    const dir = cloneOf(url, 'feature')
    const now = Math.floor(Date.now() / 1000)
    g(dir, ['checkout', '-qb', 'feature'])
    const head = commit(dir, 'f.txt', now - 3600)
    g(dir, ['checkout', '-q', 'main'])
    commit(dir, 'm.txt', now - 600)
    g(dir, ['checkout', '-q', 'feature'])
    const r = ready(await createGit(core, dir, 'fresh-feature', { fresh: true }))
    expect(r.baseRef).toEqual({ sha: head, name: 'feature' })
    expect(r.fresh?.why).toBe('work')
  })

  it('a lead\'s copy with a recent commit of its own stays its own, though another copy\'s main is newer (review case B)', async () => {
    const url = origin()
    const lead = cloneOf(url, 'lead-copy')
    const now = Math.floor(Date.now() / 1000)
    g(lead, ['checkout', '-qb', 'lead-work'])
    const head = commit(lead, 'l.txt', now - 7200)
    const other = cloneOf(url, 'other-copy')
    commit(other, 'o.txt', now - 60)
    const r = ready(await createGit(core, lead, 'fresh-lead-copy', { fresh: true, siblings: [other] }))
    expect(r.sourceRepo).toBe(lead)
    expect(r.baseRef).toEqual({ sha: head, name: 'lead-work' })
  })

  it('a retry or remake finds its branch in the copy it was made in and stays there, even when another copy is newer now', async () => {
    const url = origin()
    const stale = cloneOf(url, 'remake-stale')
    g(stale, ['checkout', '-qb', 'wt/old'])
    commit(stale, 'o.txt', T0 + DAY)
    const real = cloneOf(url, 'remake-real')
    const realTip = commit(real, 'n.txt', T0 + 30 * DAY)
    const first = ready(await createGit(core, stale, 'fresh-remake', { fresh: true, siblings: [real] }))
    expect(first.sourceRepo).toBe(real)
    // Work on the branch, then the folder is removed and the branch kept (a remake comes later).
    const work = commit(first.root, 'w.txt', T0 + 31 * DAY)
    g(real, ['worktree', 'remove', '--force', first.root])
    // Meanwhile a third copy got a newer main.
    const newer = cloneOf(url, 'remake-newer')
    commit(newer, 'z.txt', T0 + 40 * DAY)
    const again = ready(await createGit(core, stale, 'fresh-remake', { fresh: true, siblings: [newer, real] }))
    expect(again.sourceRepo).toBe(real)
    expect(headOf(again.root)).toBe(work)
    // The base is that copy's main, never the branch's own tip (which would read as merged).
    expect(again.baseRef).toEqual({ sha: realTip, name: 'main' })
    expect(again.fresh?.why).toBe('existing')
  })

  it('without fresh (a named start, an older server) the folder\'s HEAD is the base, as before', async () => {
    const url = origin()
    const stale = cloneOf(url, 'plain')
    g(stale, ['checkout', '-qb', 'wt/old'])
    const head = commit(stale, 'o.txt', T0 + DAY)
    const real = cloneOf(url, 'plain-real')
    commit(real, 'n.txt', T0 + 40 * DAY)
    const r = ready(await createGit(core, stale, 'fresh-off', { siblings: [real] }))
    expect(r.baseRef).toEqual({ sha: head, name: 'wt/old' })
    expect(r.sourceRepo).toBe(stale)
    expect(r.fresh).toBeUndefined()
  })

  it('a named base ref wins over fresh', async () => {
    const url = origin()
    const dir = cloneOf(url, 'named')
    const first = headOf(dir)
    commit(dir, 'n.txt', T0 + 5 * DAY)
    const r = ready(await createGit(core, dir, 'fresh-named', { fresh: true, baseRef: first }))
    expect(r.baseRef.sha).toBe(first)
    expect(r.fresh).toBeUndefined()
  })
})
