/**
 * An idle checkout that stays for work of its own gives its files back and loses nothing
 * (src/providers/task-dir-park.ts), against real git repos. 2027-01-01: one unlanded commit of a few
 * KB kept a tree of 360 MB, and 38 of 64 checkouts in a Mac's task directories stayed that way.
 *
 * The class is "every reason the removal rule keeps a checkout for": each is a row of KEPT_FOR, and
 * each must be parked and come back byte for byte. What git cannot write again exactly is a row of
 * STAYS_WHOLE, and nothing of it may go.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir; git runs with a clean env and a temp HOME.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { ensureTaskDir, listTaskDirs, pruneOpenTaskRepos, pruneTaskDirs, parkCheckout, unmergedWork, defaultGitRunner, PARKED_NOTE } from '../../src/providers/task-dir-core.js'

const DAY = 86_400_000
const now = Date.now()
const noneOpen = async () => [] as string[]
let tmp = ''
let root = ''
let remote = ''
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', '-c', 'protocol.file.allow=always', ...args],
    { cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(tmp, 'home'), GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const write = (p: string, text: string | Buffer = 'x\n') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }

/** Every path of a tree outside .git with its mode and content, the note left out. */
function snapshot(repo: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      const rel = path.relative(repo, p)
      if (rel === '.git' || rel === PARKED_NOTE) continue
      if (e.isDirectory()) { walk(p); continue }
      const st = fs.lstatSync(p)
      out[rel] = `${(st.mode & 0o777).toString(8)} ${e.isSymbolicLink() ? `-> ${fs.readlinkSync(p)}` : createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`
    }
  }
  walk(repo)
  return out
}
const status = (repo: string) => git(repo, 'status', '--porcelain')
const big = (seed: number) => Buffer.alloc(5 * 1024 * 1024, `line ${seed}\n`)

function touchRepo(repo: string, at: number): void {
  const s = at / 1000
  const gitDir = path.join(repo, '.git')
  for (const d of [path.join(gitDir, 'logs'), gitDir, repo]) {
    for (const name of fs.readdirSync(d)) fs.lutimesSync(path.join(d, name), s, s)
    fs.utimesSync(d, s, s)
  }
}
function clone(dir: string, name: string, at: number, work?: (repo: string) => void, ...args: string[]): string {
  const repo = path.join(dir, name)
  git(dir, 'clone', '-q', ...args, remote, repo)
  work?.(repo)
  touchRepo(repo, at)
  return repo
}
const commit = (repo: string, name = 'own.txt') => { write(path.join(repo, name), 'only here\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'only here') }
const unpark = (repo: string) => { git(repo, 'sparse-checkout', 'disable'); fs.unlinkSync(path.join(repo, PARKED_NOTE)) }

const prevVolatile = process.env.WALNUT_TASK_DIR_VOLATILE
beforeAll(() => { process.env.WALNUT_TASK_DIR_VOLATILE = '' })
afterAll(() => { if (prevVolatile === undefined) delete process.env.WALNUT_TASK_DIR_VOLATILE; else process.env.WALNUT_TASK_DIR_VOLATILE = prevVolatile })
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-task-dir-park-')))
  fs.mkdirSync(path.join(tmp, 'home'))
  root = path.join(tmp, 'state', 'open-walnut', 'tasks')
  // The repository a task clones from: its main checkout, outside the task root.
  remote = path.join(tmp, 'main-checkout')
  fs.mkdirSync(remote)
  git(remote, 'init', '-q')
  for (let i = 0; i < 4; i++) write(path.join(remote, 'src', `d${i}`, 'big.txt'), big(i))
  write(path.join(remote, 'run.sh'), '#!/bin/sh\n')
  fs.chmodSync(path.join(remote, 'run.sh'), 0o755)
  write(path.join(remote, 'name with space \u00e9.txt'), 'n\n')
  write(path.join(remote, '.gitignore'), 'node_modules/\n*.local\n')
  fs.symlinkSync('run.sh', path.join(remote, 'link'))
  git(remote, 'add', '.')
  git(remote, 'commit', '-qm', 'seed')
})
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

/** Every kind of work the removal rule keeps a checkout for (task-dir-inspect.ts reasons). */
const KEPT_FOR: Record<string, (repo: string) => void> = {
  'a commit on no remote': (r) => commit(r),
  'a commit on another branch': (r) => { git(r, 'switch', '-qc', 'side'); commit(r); git(r, 'switch', '-q', 'main') },
  'a detached HEAD with its own commit': (r) => { git(r, 'switch', '-q', '--detach'); commit(r) },
  'a changed file': (r) => fs.appendFileSync(path.join(r, 'src/d0/big.txt'), 'changed\n'),
  'a staged change': (r) => { fs.appendFileSync(path.join(r, 'src/d0/big.txt'), 'staged\n'); git(r, 'add', '.') },
  'a staged change edited again': (r) => { fs.appendFileSync(path.join(r, 'run.sh'), 'staged\n'); git(r, 'add', '.'); fs.appendFileSync(path.join(r, 'run.sh'), 'again\n') },
  'a deleted file': (r) => fs.unlinkSync(path.join(r, 'run.sh')),
  'a changed mode': (r) => fs.chmodSync(path.join(r, 'src/d1/big.txt'), 0o755),
  'an untracked file in a tracked folder': (r) => write(path.join(r, 'src/d2/note.txt'), 'mine\n'),
  'an ignored file that is no build output': (r) => write(path.join(r, 'keys.local'), 'mine\n'),
  'a stash': (r) => { fs.appendFileSync(path.join(r, 'run.sh'), 'stashed\n'); git(r, 'stash', '-q') },
}

describe('a checkout that stays for its own work', { timeout: 180_000 }, () => {
  for (const shared of [false, true]) for (const [why, work] of Object.entries(KEPT_FOR)) {
    it(`gives its files back and comes back byte for byte: ${why}${shared ? ', borrowing its objects' : ''}`, async () => {
      const dir = (await ensureTaskDir(root, 'open-task'))!
      const repo = clone(dir, 'fix', now - 9 * DAY, work, ...(shared ? ['--shared'] : []))
      clone(dir, 'latest', now - 3_600_000)
      const was = snapshot(repo)
      const wasStatus = status(repo)
      touchRepo(repo, now - 9 * DAY)
      const res = await pruneOpenTaskRepos(root, ['open-task'], { idleBefore: now - DAY, parkLatestBefore: now - 3 * DAY, openPaths: noneOpen })
      expect(res.pruned[0].repos).toEqual([])
      expect(res.pruned[0].whole).toBeUndefined()
      expect(res.pruned[0].parked).toEqual([{ repo: 'fix', files: expect.any(Number), bytes: expect.any(Number) }])
      expect(res.pruned[0].parked![0].bytes).toBeGreaterThan(8 * 1024 * 1024)
      expect(fs.existsSync(path.join(repo, 'src/d3/big.txt'))).toBe(false)
      expect(fs.existsSync(path.join(repo, PARKED_NOTE))).toBe(true)
      // git says what it said before, so no commit reads the absent files as deleted.
      expect(status(repo)).toBe(wasStatus)
      // And the removal rule still sees the work.
      if (why !== 'an ignored file that is no build output') expect(await unmergedWork(repo, defaultGitRunner, { root })).not.toEqual([])
      unpark(repo)
      expect(snapshot(repo)).toEqual(was)
      expect(status(repo)).toBe(wasStatus)
    })
  }

  it('stays whole when git could not write its files again exactly', async () => {
    const STAYS_WHOLE: Record<string, (repo: string) => void> = {
      'an object is missing': (r) => {
        commit(r)
        const id = git(r, 'rev-parse', 'HEAD:src/d0/big.txt').trim()
        git(r, 'repack', '-adq'); const packs = path.join(r, '.git/objects/pack')
        const pack = fs.readdirSync(packs).find((f) => f.endsWith('.pack'))!
        fs.renameSync(path.join(packs, pack), path.join(tmp, 'p.pack')); for (const f of fs.readdirSync(packs)) fs.rmSync(path.join(packs, f), { force: true })
        execFileSync('git', ['unpack-objects', '-q'], { cwd: r, input: fs.readFileSync(path.join(tmp, 'p.pack')) })
        fs.rmSync(path.join(r, '.git/objects', id.slice(0, 2), id.slice(2)), { force: true })
      },
      'a file git was told not to look at': (r) => { commit(r); git(r, 'update-index', '--assume-unchanged', 'src/d0/big.txt'); fs.appendFileSync(path.join(r, 'src/d0/big.txt'), 'unseen\n') },
      'a sparse checkout of its own': (r) => { commit(r); git(r, 'sparse-checkout', 'set', 'src/d0', 'src/d1', 'src/d2', 'src/d3') },
      'line ends are rewritten': (r) => { commit(r); git(r, 'config', 'core.autocrlf', 'input') },
      'a merge in progress': (r) => { commit(r); fs.writeFileSync(path.join(r, '.git/MERGE_HEAD'), git(r, 'rev-parse', 'HEAD')) },
    }
    const dir = (await ensureTaskDir(root, 'odd-task'))!
    for (const [why, work] of Object.entries(STAYS_WHOLE)) {
      const repo = clone(dir, why.replace(/ /g, '-'), now - 9 * DAY, work)
      const was = snapshot(repo)
      const res = await parkCheckout(repo, { git: defaultGitRunner, writeGit: defaultGitRunner, root, unused: () => true })
      expect({ why, parked: res.parked }).toEqual({ why, parked: false })
      expect(snapshot(repo), why).toEqual(was)
      expect(fs.existsSync(path.join(repo, PARKED_NOTE)), why).toBe(false)
    }
  })

  it('a file whose bytes on the disk are not its blob stays where it is', async () => {
    const dir = (await ensureTaskDir(root, 'filter-task'))!
    const repo = clone(dir, 'fix', now - 9 * DAY, (r) => {
      git(r, 'config', 'filter.up.clean', 'tr A-Z a-z'); git(r, 'config', 'filter.up.smudge', 'cat')
      write(path.join(r, '.gitattributes'), '*.up filter=up\n'); write(path.join(r, 'a.up'), 'LOUD\n'); git(r, 'add', '.'); git(r, 'commit', '-qm', 'filtered')
    })
    const res = await parkCheckout(repo, { git: defaultGitRunner, writeGit: defaultGitRunner, root, unused: () => true })
    expect(res.parked).toBe(true)
    expect(fs.readFileSync(path.join(repo, 'a.up'), 'utf8')).toBe('LOUD\n')
  })

  it('comes back after what it borrowed from is rewritten and packed anew, and after a clone beside it is gone', async () => {
    const dir = (await ensureTaskDir(root, 'lender-task'))!
    const first = clone(dir, 'first', now - 9 * DAY, (r) => { write(path.join(r, 'src/new.txt'), big(9)); git(r, 'add', '.'); git(r, 'commit', '-qm', 'beside') }, '--shared')
    const second = path.join(dir, 'second')
    git(dir, 'clone', '-q', '--shared', first, second)
    const was = snapshot(second)
    const packs = path.join(second, '.git/objects/pack')
    const res = await parkCheckout(second, { git: defaultGitRunner, writeGit: defaultGitRunner, root, unused: () => true })
    expect(res.parked).toBe(true)
    // Its own pack holds what the main checkout lacks, not the whole tree.
    const pack = fs.readdirSync(packs).find((f) => f.endsWith('.pack'))!
    const held = git(second, 'verify-pack', '-v', path.join(packs, pack.replace('.pack', '.idx'))).split('\n').filter((l) => / blob /.test(l))
    expect(held.map((l) => l.split(' ')[0])).toEqual([git(second, 'rev-parse', 'HEAD:src/new.txt').trim()])
    // The clone beside it loses every object of its own; what the main checkout lends stays.
    fs.writeFileSync(path.join(second, '.git/objects/info/alternates'), `${path.join(remote, '.git/objects')}\n`)
    fs.rmSync(first, { recursive: true })
    unpark(second)
    expect(snapshot(second)).toEqual(was)
  })

  it('a file written while the checkout was being parked stays, with what was written', async () => {
    const dir = (await ensureTaskDir(root, 'race-task'))!
    const repo = clone(dir, 'fix', now - 9 * DAY, (r) => commit(r))
    const p = path.join(repo, 'src/d1/big.txt')
    const res = await parkCheckout(repo, { git: defaultGitRunner, writeGit: defaultGitRunner, root, unused: () => { fs.appendFileSync(p, 'late\n'); return true } })
    expect(fs.readFileSync(p, 'utf8').endsWith('late\n')).toBe(true)
    if (res.parked) unpark(repo)
    expect(status(repo)).toContain('src/d1/big.txt')
  })

  it('never one in use, one a session works in, a fresh one, or the latest before its own wait; then the latest too', async () => {
    const dir = (await ensureTaskDir(root, 'busy-task'))!
    const open = clone(dir, 'open', now - 9 * DAY, (r) => commit(r))
    const home = clone(dir, 'home', now - 8 * DAY, (r) => commit(r))
    clone(dir, 'fresh', now - 3 * 3_600_000, (r) => commit(r))
    const latest = clone(dir, 'latest', now - 2 * 3_600_000, (r) => commit(r))
    const item = { taskId: 'busy-task', keepPaths: [home] }
    const run = (idleBefore: number, parkLatestBefore?: number) => pruneOpenTaskRepos(root, [item], { idleBefore, ...(parkLatestBefore ? { parkLatestBefore } : {}), openPaths: async () => [path.join(open, 'run.sh')] })
    const first = await run(now - DAY, now - 3 * DAY)
    expect(first.pruned[0].parked).toBeUndefined()
    expect(first.pruned[0].whole).toEqual([{ repo: 'open', why: 'in use' }])
    touchRepo(latest, now - 4 * DAY)
    touchRepo(path.join(dir, 'fresh'), now - 5 * DAY)
    // An older server names no time for the latest: nothing is parked, as before.
    expect((await run(now - DAY)).pruned[0].parked).toBeUndefined()
    expect((await run(now - DAY, now - 3 * DAY)).pruned[0].parked!.map((p) => p.repo).sort()).toEqual(['fresh', 'latest'])
  })

  it('reads as old as it was, and the next round leaves it alone', async () => {
    const dir = (await ensureTaskDir(root, 'twice-task'))!
    const repo = clone(dir, 'fix', now - 9 * DAY, (r) => commit(r))
    const run = () => pruneOpenTaskRepos(root, ['twice-task'], { idleBefore: now - DAY, parkLatestBefore: now - 3 * DAY, openPaths: noneOpen })
    expect((await run()).pruned[0].parked).toHaveLength(1)
    for (const p of [repo, path.join(repo, '.git'), path.join(repo, '.git/index'), path.join(repo, PARKED_NOTE)]) expect(fs.statSync(p).mtimeMs, p).toBeLessThan(now - 8 * DAY)
    expect((await run()).pruned[0].whole).toEqual([{ repo: 'fix', why: 'a sparse checkout already' }])
  })

  it('once its work has landed the parked checkout goes whole, its note no reason to stay', async () => {
    const dir = (await ensureTaskDir(root, 'landed-task'))!
    const repo = clone(dir, 'fix', now - 9 * DAY, (r) => commit(r))
    clone(dir, 'latest', now - 3_600_000)
    const run = () => pruneOpenTaskRepos(root, ['landed-task'], { idleBefore: now - DAY, parkLatestBefore: now - 3 * DAY, openPaths: noneOpen })
    expect((await run()).pruned[0].parked).toHaveLength(1)
    git(remote, 'pull', '-q', repo, 'main')
    expect((await run()).pruned[0].repos).toEqual(['fix'])
  })

  it("a finished task's clones that stay are parked when the server asks, and the marker says so", async () => {
    const dir = (await ensureTaskDir(root, 'done-task'))!
    clone(dir, 'fix', now - 9 * DAY, (r) => commit(r))
    clone(dir, 'clean', now - 9 * DAY)
    expect((await pruneTaskDirs(root, ['done-task'])).pruned[0]).toEqual({ taskId: 'done-task', repos: ['clean'], builds: [] })
    expect((await listTaskDirs(root))[0].parkedAt).toBeUndefined()
    const res = await pruneTaskDirs(root, ['done-task'], { park: { openPaths: noneOpen } })
    expect(res.pruned[0].parked!.map((p) => p.repo)).toEqual(['fix'])
    expect((await listTaskDirs(root))[0].parkedAt).toBeTruthy()
  })
})
