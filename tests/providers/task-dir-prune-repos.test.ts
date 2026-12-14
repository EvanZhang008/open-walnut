/**
 * An open task's idle clones (src/providers/task-dir-core.ts pruneOpenTaskRepos), against real
 * git repos. 2026-12-12: every experiment or fix opened a fresh checkout and none went while its
 * task stayed open: 70 checkouts, about 18 GB, in the Mac's task directories, one task with 11.
 * Only a clone that holds nothing unique, nobody touched for days, no process has a file in and
 * that is not the task's latest may go.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir; git runs with a clean env and a temp
 * HOME (no user config, no hooks), and only on repos made here.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ensureTaskDir, listTaskDirs, pruneOpenTaskRepos, defaultGitRunner } from '../../src/providers/task-dir-core.js'

let tmp = ''
let root = ''
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(tmp, 'home'), GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' })
const write = (p: string, text = 'x\n') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }

/** One bare "remote" with one commit, shared by every clone of a test. */
function remote(): string {
  const bare = path.join(tmp, 'remote.git')
  if (fs.existsSync(bare)) return bare
  fs.mkdirSync(bare, { recursive: true })
  git(bare, 'init', '--bare', '-q')
  const seed = path.join(tmp, 'seed')
  fs.mkdirSync(seed)
  git(seed, 'init', '-q')
  write(path.join(seed, 'a.txt'), 'a\n')
  write(path.join(seed, '.gitignore'), 'node_modules/\n')
  git(seed, 'add', '.')
  git(seed, 'commit', '-qm', 'seed')
  git(seed, 'push', '-q', bare, 'HEAD:main')
  return bare
}

/** Every time the prune reads for a repo (its top entries, its git dir's and reflog's) set to `at`. */
function touchRepo(repo: string, at: number): void {
  const s = at / 1000
  const gitDir = path.join(repo, '.git')
  for (const d of [path.join(gitDir, 'logs'), gitDir, repo]) {
    for (const name of fs.readdirSync(d)) fs.utimesSync(path.join(d, name), s, s)
    fs.utimesSync(d, s, s)
  }
}

function clone(dir: string, name: string, at: number): string {
  const work = path.join(dir, name)
  git(dir, 'clone', '-q', remote(), work)
  touchRepo(work, at)
  return work
}

const DAY = 86_400_000
const now = Date.now()
const idleBefore = now - 3 * DAY
const noneOpen = async () => [] as string[]

const prevVolatile = process.env.WALNUT_TASK_DIR_VOLATILE
beforeAll(() => { process.env.WALNUT_TASK_DIR_VOLATILE = '' })
afterAll(() => { if (prevVolatile === undefined) delete process.env.WALNUT_TASK_DIR_VOLATILE; else process.env.WALNUT_TASK_DIR_VOLATILE = prevVolatile })
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-task-dir-repos-')))
  fs.mkdirSync(path.join(tmp, 'home'))
  root = path.join(tmp, 'state', 'open-walnut', 'tasks')
})
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

describe('pruneOpenTaskRepos (an open task\'s idle clones)', { timeout: 180_000 }, () => {
  it('removes idle clean clones; keeps the latest, a fresh one, work of its own and files outside a repo', async () => {
    const dir = (await ensureTaskDir(root, 'open-task'))!
    clone(dir, 'probe-1', now - 9 * DAY)
    const withDeps = clone(dir, 'probe-2', now - 8 * DAY)
    write(path.join(withDeps, 'node_modules', 'pkg', 'index.js'))
    touchRepo(withDeps, now - 8 * DAY)
    const wip = clone(dir, 'wip', now - 7 * DAY)
    write(path.join(wip, 'a.txt'), 'changed\n')
    touchRepo(wip, now - 7 * DAY)
    const ahead = clone(dir, 'ahead', now - 6 * DAY)
    write(path.join(ahead, 'b.txt'))
    git(ahead, 'add', '.')
    git(ahead, 'commit', '-qm', 'only here')
    touchRepo(ahead, now - 6 * DAY)
    clone(dir, 'yesterday', now - DAY)
    clone(dir, 'today', now - 3_600_000)
    write(path.join(dir, 'evidence', 'run.mp4'))

    const res = await pruneOpenTaskRepos(root, ['open-task'], { idleBefore, openPaths: noneOpen })
    expect(res.kept).toEqual([])
    expect(res.pruned).toHaveLength(1)
    expect(res.pruned[0].repos.sort()).toEqual(['probe-1', 'probe-2'])
    expect(fs.existsSync(path.join(dir, 'probe-1'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'probe-2'))).toBe(false)
    expect(fs.readFileSync(path.join(wip, 'a.txt'), 'utf8')).toBe('changed\n')
    expect(git(ahead, 'log', '-1', '--format=%s').trim()).toBe('only here')
    expect(fs.existsSync(path.join(dir, 'yesterday', 'a.txt'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'today', 'a.txt'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'evidence', 'run.mp4'))).toBe(true)
  })

  it('keeps the most recently touched clone even when every clone is idle', async () => {
    const dir = (await ensureTaskDir(root, 'quiet-task'))!
    clone(dir, 'older', now - 20 * DAY)
    clone(dir, 'newer', now - 10 * DAY)
    const res = await pruneOpenTaskRepos(root, ['quiet-task'], { idleBefore, openPaths: noneOpen })
    expect(res.pruned[0].repos).toEqual(['older'])
    expect(fs.existsSync(path.join(dir, 'newer', 'a.txt'))).toBe(true)
  })

  it('a repo whose time cannot be read is never the latest and never goes; the latest readable one stays', async () => {
    const dir = (await ensureTaskDir(root, 'odd-task'))!
    // A fresh git init: no commit, no reflog folder, so its time does not read.
    fs.mkdirSync(path.join(dir, 'scratch'))
    git(path.join(dir, 'scratch'), 'init', '-q')
    clone(dir, 'fix-a', now - 10 * DAY)
    clone(dir, 'fix-b', now - 4 * DAY)
    const res = await pruneOpenTaskRepos(root, ['odd-task'], { idleBefore, openPaths: noneOpen })
    expect(res.pruned[0].repos).toEqual(['fix-a'])
    expect(fs.existsSync(path.join(dir, 'fix-b', 'a.txt'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'scratch', '.git'))).toBe(true)
  })

  it("keeps the clone a folder of the task's sessions is in, a recording under an ignored test-results, a stash, a detached HEAD's own commit and a linked repo", async () => {
    const dir = (await ensureTaskDir(root, 'kept-task'))!
    const home = clone(dir, 'session-home', now - 9 * DAY)
    fs.mkdirSync(path.join(home, 'web'))
    touchRepo(home, now - 9 * DAY)
    const proof = clone(dir, 'proof', now - 9 * DAY)
    fs.appendFileSync(path.join(proof, '.git', 'info', 'exclude'), 'test-results/\n')
    write(path.join(proof, 'test-results', 'webkit-1', 'video.webm'))
    touchRepo(proof, now - 9 * DAY)
    const stashed = clone(dir, 'stashed', now - 9 * DAY)
    write(path.join(stashed, 'a.txt'), 'later\n')
    git(stashed, 'stash', '-q')
    touchRepo(stashed, now - 9 * DAY)
    const detached = clone(dir, 'detached', now - 9 * DAY)
    git(detached, 'checkout', '-q', '--detach')
    write(path.join(detached, 'c.txt'))
    git(detached, 'add', '.')
    git(detached, 'commit', '-qm', 'detached only')
    touchRepo(detached, now - 9 * DAY)
    const outside = path.join(tmp, 'elsewhere')
    fs.mkdirSync(outside)
    const shared = clone(outside, 'shared', now - 9 * DAY)
    fs.symlinkSync(shared, path.join(dir, 'link'))
    clone(dir, 'latest', now - 5 * DAY)

    const res = await pruneOpenTaskRepos(root, [{ taskId: 'kept-task', keepPaths: [path.join(home, 'web')] }], { idleBefore, openPaths: noneOpen })
    expect(res.pruned[0].repos).toEqual([])
    expect(fs.existsSync(path.join(home, 'a.txt'))).toBe(true)
    expect(fs.existsSync(path.join(proof, 'test-results', 'webkit-1', 'video.webm'))).toBe(true)
    expect(git(stashed, 'stash', 'list').trim()).not.toBe('')
    expect(git(detached, 'log', '-1', '--format=%s').trim()).toBe('detached only')
    expect(fs.existsSync(path.join(shared, 'a.txt'))).toBe(true)
  })

  it('a session that starts while the checks run keeps the clone, and a prune leaves the directory time and stamps the marker', async () => {
    const dir = (await ensureTaskDir(root, 'late-task'))!
    clone(dir, 'old', now - 9 * DAY)
    clone(dir, 'latest', now - 5 * DAY)
    const t = (now - 2 * DAY) / 1000
    fs.utimesSync(dir, t, t)
    let calls = 0
    // Free at the first look, busy by the recheck right before the removal.
    const res = await pruneOpenTaskRepos(root, ['late-task'], { idleBefore, openPaths: noneOpen, busy: () => ++calls > 1 })
    expect(res.pruned[0].repos).toEqual([])
    expect(fs.existsSync(path.join(dir, 'old', 'a.txt'))).toBe(true)
    expect(Math.floor(fs.statSync(dir).mtimeMs / 1000)).toBe(Math.floor(t))
    const [entry] = await listTaskDirs(root)
    expect(Date.parse(entry.reposPrunedAt!)).toBeGreaterThan(now - 60_000)
  })

  it('keeps a clone a process has a file or working directory in, and all of them when open files cannot be read', async () => {
    const dir = (await ensureTaskDir(root, 'held-task'))!
    const held = clone(dir, 'held', now - 9 * DAY)
    clone(dir, 'loose', now - 8 * DAY)
    clone(dir, 'latest', now - 5 * DAY)
    const unknown = await pruneOpenTaskRepos(root, ['held-task'], { idleBefore, openPaths: async () => null })
    expect(unknown.pruned[0].repos).toEqual([])
    const res = await pruneOpenTaskRepos(root, ['held-task'], { idleBefore, openPaths: async () => [path.join(held, 'a.txt')] })
    expect(res.pruned[0].repos).toEqual(['loose'])
    expect(fs.existsSync(path.join(held, 'a.txt'))).toBe(true)
  })

  it('skips a directory a live session or host command of its task works in', async () => {
    const dir = (await ensureTaskDir(root, 'running-task'))!
    clone(dir, 'old', now - 9 * DAY)
    clone(dir, 'latest', now - 5 * DAY)
    const res = await pruneOpenTaskRepos(root, ['running-task'], { idleBefore, openPaths: noneOpen, busy: () => true })
    expect(res.kept).toEqual([{ taskId: 'running-task', reasons: ['a live session works in it'] }])
    expect(fs.existsSync(path.join(dir, 'old', 'a.txt'))).toBe(true)
  })

  it('keeps a clone another clone under the root borrows objects from', async () => {
    const dir = (await ensureTaskDir(root, 'lender-task'))!
    const lender = clone(dir, 'lender', now - 9 * DAY)
    clone(dir, 'latest', now - 5 * DAY)
    const other = (await ensureTaskDir(root, 'borrower-task'))!
    git(other, 'clone', '-q', '--shared', lender, 'borrower')
    const res = await pruneOpenTaskRepos(root, ['lender-task'], { idleBefore, openPaths: noneOpen })
    expect(res.pruned[0].repos).toEqual([])
    expect(fs.existsSync(path.join(lender, 'a.txt'))).toBe(true)
    // Without the borrower the same clone goes: the borrow was what kept it.
    fs.rmSync(path.join(other, 'borrower'), { recursive: true })
    const again = await pruneOpenTaskRepos(root, ['lender-task'], { idleBefore, openPaths: noneOpen })
    expect(again.pruned[0].repos).toEqual(['lender'])
  })

  it("the sweep's own git reads never rewrite a repo's index, so its check does not make a clone look used", async () => {
    const dir = (await ensureTaskDir(root, 'index-task'))!
    const repo = clone(dir, 'repo', now - 9 * DAY)
    // A changed stat (not content) makes a plain `git status` rewrite the index.
    fs.utimesSync(path.join(repo, 'a.txt'), (now - 8 * DAY) / 1000, (now - 8 * DAY) / 1000)
    touchRepo(repo, now - 9 * DAY)
    const before = fs.statSync(path.join(repo, '.git', 'index')).mtimeMs
    await defaultGitRunner(repo, ['status', '--porcelain', '-z', '--untracked-files=normal'])
    expect(fs.statSync(path.join(repo, '.git', 'index')).mtimeMs).toBe(before)
  })
})
