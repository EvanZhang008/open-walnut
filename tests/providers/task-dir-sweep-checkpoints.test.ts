/**
 * The host side of the task-dir sweeps on a big host, against real git repos
 * (src/providers/task-dir-core.ts, task-dir-borrow-index.ts).
 *
 * 2026-12-12, a dev host with 1,588 task directories: 401 of 410 finished ones were kept as "too
 * large or unreadable" (a depth limit of 6 read a checkout's deep source folder as unseen), 308 for
 * "a stash" that was the main checkout's (they were worktrees of it), every prune answered "could
 * not check which repos borrow objects" (a whole-root walk over its budget), and nothing said where
 * a sweep stopped. Pinned:
 *  - a deep tree in a clean clone is seen whole, and the directory goes;
 *  - a worktree of a repo kept elsewhere is not kept for that repo's stash; a clone's own stash still keeps it;
 *  - a sweep stopped at a checkpoint names what it never looked at (`unfinished`), stamps nothing
 *    it did not finish, and a kept directory says when it was looked at, its time put back;
 *  - the borrow index walks a directory again only when it may have changed, and a removal keeps a
 *    directory whose repo another task directory's clone borrows from.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir; git runs with a clean env and a temp HOME
 * (no user config, no hooks), and only on repos made here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import childProcess from 'node:child_process'
import { createBorrowIndex, ensureTaskDir, gitRunnerWith, inspectTaskDir, listTaskDirs, pruneCacheEntries, pruneHostCaches, pruneTaskDirs, removeTaskDirs, sweepStop } from '../../src/providers/task-dir-core.js'
import type { BorrowFs } from '../../src/providers/task-dir-borrow-index.js'
import { findRepos } from '../../src/providers/task-dir-inspect.js'
import { isRoot, useSweepFixture, walkClock } from './task-dir-sweep-fixture.js'

const { fx, git, remote, doneDir, marker, lenderAndBorrower } = useSweepFixture()
const noBorrows = async () => ({ lenders: new Map<string, Set<string>>(), walked: 0, unknown: [], continuing: [] })

describe('what a finished directory is kept for', () => {
  it('a clean clone with a source tree deeper than six folders is seen whole, and its directory goes', async () => {
    const dir = await doneDir('deep-task')
    const { bare } = remote('deep')
    const work = path.join(dir, 'app')
    git(dir, 'clone', '-q', bare, work)
    const deep = path.join(work, 'web', 'src', 'components', 'settings', 'sections', 'inner')
    fs.mkdirSync(deep, { recursive: true })
    fs.writeFileSync(path.join(deep, 'x.ts'), 'x\n')
    git(work, 'add', '.')
    git(work, 'commit', '-qm', 'deep')
    git(work, 'push', '-q', 'origin', 'HEAD:main')
    const res = await removeTaskDirs(fx.root, ['deep-task'])
    expect(res.kept).toEqual([])
    expect(res.removed).toEqual(['deep-task'])
  })

  it("a worktree of a repo kept elsewhere is not kept for that repo's stash; a clone's own stash still keeps its directory", async () => {
    const { seed } = remote('main')
    fs.writeFileSync(path.join(seed, 'a.txt'), 'stashed\n')
    git(seed, 'stash', '-q')
    const linked = await doneDir('linked-task')
    git(seed, 'worktree', 'add', '-q', '--detach', path.join(linked, 'open-walnut'), 'HEAD')
    const own = await doneDir('own-stash')
    const work = path.join(own, 'app')
    git(own, 'clone', '-q', path.join(fx.tmp, 'remote-main.git'), work)
    fs.writeFileSync(path.join(work, 'a.txt'), 'mine\n')
    git(work, 'stash', '-q')
    const res = await removeTaskDirs(fx.root, ['linked-task', 'own-stash'])
    expect(res.removed).toEqual(['linked-task'])
    expect(res.kept).toEqual([{ taskId: 'own-stash', reasons: ['app: a stash'] }])
    // The stash stays where it lives, and the repo forgets the removed worktree.
    expect(git(seed, 'stash', 'list').trim()).not.toBe('')
    expect(git(seed, 'worktree', 'list')).not.toContain('linked-task')
  })
})

describe('a sweep stopped at a checkpoint', () => {
  it('names what it never looked at, and a kept directory says when it was looked at, its time put back', async () => {
    const { bare } = remote('stop')
    const ids = ['first', 'second', 'third']
    for (const id of ids) {
      const dir = await doneDir(id)
      git(dir, 'clone', '-q', bare, path.join(dir, 'app'))
      fs.writeFileSync(path.join(dir, 'app', 'untracked.txt'), 'work\n')
    }
    const before = fs.statSync(path.join(fx.root, 'first')).mtimeMs
    let asks = 0
    // Stops at the second directory's first checkpoint (the first one's: its start, its one repo, its end).
    const res = await removeTaskDirs(fx.root, ids, { stop: () => (++asks > 3 ? 'deadline' : null) })
    expect(res.kept.map((k) => k.taskId)).toEqual(['first'])
    expect(res.unfinished).toEqual(['second', 'third'])
    expect(res.stopped).toBe('deadline')
    expect(marker(path.join(fx.root, 'first')).removeCheckedAt).toBeTruthy()
    expect(marker(path.join(fx.root, 'second')).removeCheckedAt).toBeUndefined()
    expect(Math.abs(fs.statSync(path.join(fx.root, 'first')).mtimeMs - before)).toBeLessThan(1)
    // The list shows the stamp, so the leader asks the never-looked-at first.
    const listed = await listTaskDirs(fx.root)
    expect(listed.find((d) => d.taskId === 'first')?.removeCheckedAt).toBeTruthy()
  })

  it('a prune stopped inside a directory stamps nothing there and lists it to ask again', async () => {
    const { bare } = remote('prune-stop')
    const dir = await doneDir('pruned-later')
    git(dir, 'clone', '-q', bare, path.join(dir, 'a'))
    git(dir, 'clone', '-q', bare, path.join(dir, 'b'))
    let asks = 0
    const res = await pruneTaskDirs(fx.root, ['pruned-later'], { stop: () => (++asks > 3 ? 'handover' : null), lenders: noBorrows })
    expect(res.stopped).toBe('handover')
    expect(res.unfinished).toEqual(['pruned-later'])
    expect(marker(dir).prunedAt).toBeUndefined()
    // Asked again with nothing to stop it, the rest goes and the directory is stamped.
    const again = await pruneTaskDirs(fx.root, ['pruned-later'], { lenders: noBorrows })
    expect(again.unfinished).toBeUndefined()
    expect(fs.existsSync(path.join(dir, 'a')) || fs.existsSync(path.join(dir, 'b'))).toBe(false)
    expect(marker(dir).prunedAt).toBeTruthy()
  })
})

describe('the borrow index', () => {
  it('walks a directory again only when it may have changed, and a removal keeps a lender of another task directory', async () => {
    const { bare } = remote('lend')
    const lender = await doneDir('lender-task')
    const lent = path.join(lender, 'app')
    git(lender, 'clone', '-q', bare, lent)
    const other = await doneDir('borrower-task')
    // Time goes on between the steps (tick), as it does between a host's walks.
    let clock = walkClock()
    const tick = (): Date => new Date((clock += 10_000))
    const index = createBorrowIndex(fx.root, { now: () => clock })
    const first = await index.lenders()
    expect(first?.walked).toBe(2)
    expect(first?.lenders.size).toBe(0)
    // Nothing changed: answered from the records.
    expect((await index.lenders())?.walked).toBe(0)
    // A clone made in a directory changes its time (here stamped after the walk on the test's clock,
    // which runs ahead of the real one): that directory alone is walked again.
    const borrower = path.join(other, 'borrower')
    git(other, 'clone', '-q', '--shared', lent, borrower)
    // Its commits are on a remote it trusts too, so nothing but the borrow decides.
    git(borrower, 'remote', 'add', 'up', bare)
    git(borrower, 'fetch', '-q', 'up')
    const changed = tick()
    fs.utimesSync(other, changed, changed)
    tick()
    const after = await index.lenders()
    expect(after?.walked).toBe(1)
    const objects = fs.realpathSync(path.join(lent, '.git', 'objects'))
    expect([...after!.lenders.get(objects) ?? []]).toEqual(['borrower-task'])
    // A use of a directory (its marker) is a sign too, and so is live work in it.
    await ensureTaskDir(fx.root, 'lender-task', undefined, tick())
    tick()
    expect((await index.lenders())?.walked).toBe(1)
    expect((await index.lenders({ busy: (_d, name) => name === 'lender-task' }))?.walked).toBe(1)
    expect((await index.lenders())?.walked).toBe(1)
    expect((await index.lenders())?.walked).toBe(0)

    const lenders = () => index.lenders()
    const res = await removeTaskDirs(fx.root, [{ taskId: 'lender-task', usedBefore: Date.now() + 60_000 }], { lenders })
    expect(res.removed).toEqual([])
    expect(res.kept[0].reasons[0]).toMatch(/a repo in task directory borrower-task borrows its objects/)
    // The borrower's own directory goes with its borrow.
    const gone = await removeTaskDirs(fx.root, [{ taskId: 'borrower-task', usedBefore: Date.now() + 60_000 }], { lenders })
    expect(gone.removed).toEqual(['borrower-task'])
  })

  it('a removal whose borrow walk a checkpoint stopped removes nothing and asks again', async () => {
    const { bare } = remote('halt')
    const dir = await doneDir('halted-task')
    git(dir, 'clone', '-q', bare, path.join(dir, 'app'))
    let walking = false
    const res = await removeTaskDirs(fx.root, ['halted-task'], {
      stop: () => (walking ? 'handover' : null),
      lenders: async () => { walking = true; return null },
    })
    expect(res.removed).toEqual([])
    expect(res.unfinished).toEqual(['halted-task'])
    expect(fs.existsSync(path.join(dir, 'app'))).toBe(true)
  })

  it('a directory too big for one call is unknown in it, and the others still get their records', async () => {
    await doneDir('small-task')
    const index = createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12 })
    expect((await index.lenders())?.unknown).toEqual([])
    const big = await doneDir('big-task')
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(big, `d${i}`))
    const first = await index.lenders()
    expect(first?.unknown).toEqual(['big-task'])
    expect(first?.continuing).toEqual(['big-task'])
    // The small one answers from its record; the big one's walk goes on.
    expect((await index.lenders())?.walked).toBe(1)
  })
})

describe('round 1 of the review: a borrow that is not known keeps its lender', () => {
  it.skipIf(isRoot)('an unreadable directory is unknown, never gone: its lender is neither pruned nor removed', async () => {
    const { lender, borrowerDir } = await lenderAndBorrower()
    fs.chmodSync(borrowerDir, 0o000)
    fx.locked.push(borrowerDir)
    const index = createBorrowIndex(fx.root, { now: walkClock })
    const answer = await index.lenders()
    expect(answer?.unknown).toEqual(['borrower-task'])
    const pruned = await pruneTaskDirs(fx.root, ['lender-task'], { lenders: () => index.lenders() })
    expect(pruned.kept).toEqual([{ taskId: 'lender-task', reasons: ['could not check which repos borrow objects'] }])
    const removed = await removeTaskDirs(fx.root, ['lender-task'], { lenders: () => index.lenders() })
    expect(removed.removed).toEqual([])
    expect(removed.kept[0].reasons[0]).toMatch(/could not check which repos borrow objects/)
    expect(fs.existsSync(path.join(lender, 'app', '.git'))).toBe(true)
  })

  it('a read that fails with EMFILE or EIO is unknown, never "no borrows"', async () => {
    await lenderAndBorrower()
    for (const code of ['EMFILE', 'EIO']) {
      const failing: BorrowFs = {
        readdir: async (d) => { if (d.endsWith('borrower-task')) throw Object.assign(new Error(code), { code }); return fs.promises.readdir(d, { withFileTypes: true }) },
        stat: (p) => fs.promises.stat(p), lstat: (p) => fs.promises.lstat(p), readFile: (p) => fs.promises.readFile(p, 'utf8'),
      }
      const answer = await createBorrowIndex(fx.root, { now: walkClock, fs: failing }).lenders()
      expect(answer?.unknown, code).toEqual(['borrower-task'])
    }
  })

  it('the records are kept on disk: a new Walnut server walks nothing that did not change', async () => {
    await lenderAndBorrower()
    const file = path.join(fx.root, '.walnut-borrow-index.json')
    expect((await createBorrowIndex(fx.root, { now: walkClock, file }).lenders())?.walked).toBe(2)
    const next = await createBorrowIndex(fx.root, { now: walkClock, file }).lenders()
    expect(next?.walked).toBe(0)
    expect(next?.lenders.size).toBe(1)
    // Not a task directory: never listed, never swept.
    expect((await listTaskDirs(fx.root)).map((d) => d.taskId).sort()).toEqual(['borrower-task', 'lender-task'])
    // A file that does not parse is read as empty.
    fs.writeFileSync(file, '{not json')
    expect((await createBorrowIndex(fx.root, { now: walkClock, file }).lenders())?.walked).toBe(2)
  })

  it('while a borrow is unknown, a directory with an object store stays and one with only a worktree of an outside repo goes', async () => {
    const { seed } = remote('outside')
    const own = await doneDir('own-store')
    git(own, 'clone', '-q', path.join(fx.tmp, 'remote-outside.git'), path.join(own, 'app'))
    const linked = await doneDir('linked-only')
    git(seed, 'worktree', 'add', '-q', '--detach', path.join(linked, 'wt'), 'HEAD')
    const unknownAnswer = async () => ({ lenders: new Map<string, Set<string>>(), walked: 0, unknown: ['someone-else'], continuing: [] })
    const res = await removeTaskDirs(fx.root, ['own-store', 'linked-only'], { lenders: unknownAnswer })
    expect(res.removed).toEqual(['linked-only'])
    expect(res.kept).toEqual([{ taskId: 'own-store', reasons: ['could not check which repos borrow objects (1 directories not walked)'] }])
  })
})

describe('round 1 of the review: every long step sees the stop', () => {
  it('the repo walk stops inside a big tree, so one directory never runs past the budget', async () => {
    const dir = await doneDir('big-tree')
    for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) fs.mkdirSync(path.join(dir, `a${i}`, `b${j}`), { recursive: true })
    const walk: { dirs: number; stop?: () => 'deadline' | null; stopped?: string } = { dirs: 100_000, stop: () => 'deadline' }
    const found: Array<{ dir: string; kind: string }> = []
    expect(await findRepos(dir, 0, found as never, walk as never)).toBe(false)
    expect(walk.stopped).toBe('deadline')
    // Well before the end of the tree: the checkpoint comes every few hundred folders.
    expect(walk.dirs).toBeGreaterThan(100_000 - 931)
    expect((await inspectTaskDir(dir, undefined, { root: fx.root, stop: () => 'deadline' })).stopped).toBe('deadline')
  })

  it("an update's pause ends the git call a sweep is waiting on, by its own child", async () => {
    const ac = new AbortController()
    // The real git, its child's kill counted: the abort's own listener is the one that ends it.
    const kills: string[] = []
    const execFile = ((...args: Parameters<typeof childProcess.execFile>) => {
      const child = childProcess.execFile(...args)
      const kill = child.kill.bind(child)
      child.kill = (sig?: NodeJS.Signals | number) => { kills.push(String(sig)); return kill(sig) }
      return child
    }) as typeof childProcess.execFile
    const run = gitRunnerWith({ execFile }, sweepStop(ac.signal, 60_000))
    // hash-object --stdin waits on its input, which this call never sends: only a kill ends it.
    const call = run(fx.tmp, ['hash-object', '--stdin'])
    ac.abort()
    // Abort listeners run inside abort(): the kill came from the pause, not from a timeout later.
    expect(kills).toEqual(['SIGTERM'])
    await expect(call).rejects.toBeTruthy()
    // A stopped sweep starts no new git call at all.
    await expect(run(fx.tmp, ['--version'])).rejects.toThrow(/the sweep stopped \(handover\)/)
  })

  it('the cache prune counts the entries it skips toward its checkpoint, and stops removing at once', async () => {
    const cache = path.join(fx.tmp, 'cache')
    fs.mkdirSync(cache)
    for (let i = 0; i < 120; i++) fs.writeFileSync(path.join(cache, `f${i}`), 'x')
    let asks = 0
    await pruneHostCaches([cache], 86_400_000, Date.now(), () => { asks++; return null })
    // Every file is new, so each is skipped: the stop is read every 50 entries, not every entry.
    expect(asks).toBeLessThan(10)

    const pkgs = path.join(fx.tmp, 'pkgs')
    for (let i = 0; i < 5; i++) fs.mkdirSync(path.join(pkgs, `left-pad@1.0.${i}@@@1`), { recursive: true })
    const old = new Date(Date.now() - 30 * 86_400_000)
    for (let i = 0; i < 5; i++) fs.utimesSync(path.join(pkgs, `left-pad@1.0.${i}@@@1`), old, old)
    let reads = 0
    // Go on for the folder and its first entry, then stop.
    const res = await pruneCacheEntries([pkgs], 86_400_000, { stop: () => (++reads > 2 ? 'deadline' : null) })
    expect(res.removedFiles).toBe(1)
    expect(reads).toBe(3)
  })
})

describe('round 1 of the review: what a removal keeps, and a stash made in a worktree', () => {
  it('a directory kept because its task is busy says it was looked at, so it does not take every round', async () => {
    const dir = await doneDir('busy-task')
    const res = await removeTaskDirs(fx.root, ['busy-task'], { busy: () => true })
    expect(res.kept).toEqual([{ taskId: 'busy-task', reasons: ['a live session works in it'] }])
    expect(marker(dir).removeCheckedAt).toBeTruthy()
  })

  it('a stash made from inside a linked worktree lives in its repo: the worktree directory goes and the stash stays', async () => {
    const { seed } = remote('wt-stash')
    const dir = await doneDir('wt-stash-task')
    const wt = path.join(dir, 'wt')
    git(seed, 'worktree', 'add', '-q', '-b', 'side', wt, 'HEAD')
    fs.writeFileSync(path.join(wt, 'a.txt'), 'made in the worktree\n')
    git(wt, 'stash', '-q')
    const res = await removeTaskDirs(fx.root, ['wt-stash-task'])
    expect(res.removed).toEqual(['wt-stash-task'])
    expect(git(seed, 'stash', 'list').trim()).not.toBe('')
    expect(git(seed, 'show', 'stash@{0}:a.txt')).toBe('made in the worktree\n')
  })
})

