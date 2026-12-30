/**
 * Work the task-dir sweeps must see before they delete anything, and the edges of a stopped sweep
 * (src/providers/task-dir-inspect.ts, task-dir-core.ts, task-dir-borrow-index.ts, task-dir-builds.ts).
 * Pinned by the second review of the sweep fix (2026-12-12):
 *  - a rebase with --autostash stopped at `break` holds the user's uncommitted work only in its
 *    state folder (no ref, no stash): a clone and a worktree of a repo kept elsewhere both keep;
 *  - a repo in another task directory that borrows from an object store the repo walk does not see
 *    (one under node_modules) keeps its lender;
 *  - an lsof started after an update's pause already asked is ended at once, and bounded by the budget;
 *  - a stop that lands right after a removal still prunes the worktree record it left;
 *  - a borrow record walked "in the future", or of another folder under the same name, is walked again.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir (task-dir-sweep-fixture.ts); git runs with
 * a clean env and a temp HOME, and only on repos made here.
 */
import { EventEmitter } from 'node:events'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createBorrowIndex, ensureTaskDir, gitRunnerWith, readOpenPaths, removeTaskDirs, sweepStop } from '../../src/providers/task-dir-core.js'
import { OLD, useSweepFixture, walkClock } from './task-dir-sweep-fixture.js'

const { fx, git, remote, doneDir } = useSweepFixture()

/** `git rebase -i --autostash HEAD~1` in `repo`, stopped at a `break` before the first pick. */
function rebaseStoppedAtBreak(repo: string): void {
  const editor = path.join(fx.tmp, 'break-first.sh')
  fs.writeFileSync(editor, '#!/bin/sh\n{ echo break; cat "$1"; } > "$1.t" && mv "$1.t" "$1"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(repo, 'a.txt'), 'not committed yet\n')
  git(repo, '-c', `sequence.editor=${editor}`, 'rebase', '-q', '-i', '--autostash', 'HEAD~1')
}

describe('an unfinished rebase or merge keeps its directory', () => {
  it('a clone stopped in `rebase -i --autostash` keeps: its uncommitted work is only in the autostash', async () => {
    const { bare } = remote('rebase')
    const dir = await doneDir('rebasing-clone')
    const work = path.join(dir, 'app')
    git(dir, 'clone', '-q', bare, work)
    fs.writeFileSync(path.join(work, 'b.txt'), 'b\n')
    git(work, 'add', '.')
    git(work, 'commit', '-qm', 'second')
    git(work, 'push', '-q', 'origin', 'HEAD:main')
    rebaseStoppedAtBreak(work)
    // The work tree is clean and no stash lists it: only the rebase's own file names the commit.
    expect(fs.existsSync(path.join(work, '.git', 'rebase-merge', 'autostash'))).toBe(true)
    expect(git(work, 'status', '--porcelain')).toBe('')
    const res = await removeTaskDirs(fx.root, ['rebasing-clone'])
    expect(res.removed).toEqual([])
    expect(res.kept).toEqual([{ taskId: 'rebasing-clone', reasons: ['app: an operation in progress (rebase-merge)'] }])
    expect(fs.existsSync(path.join(work, '.git', 'rebase-merge', 'autostash'))).toBe(true)
  })

  it('a worktree of a repo kept elsewhere keeps too: its rebase state lives in that repo and goes with the worktree record', async () => {
    const { seed } = remote('rebase-wt')
    fs.writeFileSync(path.join(seed, 'b.txt'), 'b\n')
    git(seed, 'add', '.')
    git(seed, 'commit', '-qm', 'second')
    const dir = await doneDir('rebasing-worktree')
    const wt = path.join(dir, 'wt')
    git(seed, 'worktree', 'add', '-q', '-b', 'side', wt, 'HEAD')
    rebaseStoppedAtBreak(wt)
    const state = path.join(seed, '.git', 'worktrees', 'wt', 'rebase-merge', 'autostash')
    expect(fs.existsSync(state)).toBe(true)
    const res = await removeTaskDirs(fx.root, ['rebasing-worktree'])
    expect(res.removed).toEqual([])
    expect(res.kept).toEqual([{ taskId: 'rebasing-worktree', reasons: ['wt: an operation in progress (rebase-merge)'] }])
    expect(fs.existsSync(state)).toBe(true)
  })
})

describe('a known borrower keeps its lender, wherever the lent store sits', () => {
  it('a store under node_modules (which the repo walk skips) is kept for the task directory that borrows it', async () => {
    const { bare } = remote('hidden-lender')
    const lender = await doneDir('hidden-lender')
    const store = path.join(lender, 'node_modules', 'pkg')
    git(lender, 'clone', '-q', bare, store)
    const borrowerDir = await doneDir('hidden-borrower')
    git(borrowerDir, 'clone', '-q', '--shared', store, path.join(borrowerDir, 'b'))
    const index = createBorrowIndex(fx.root, { now: walkClock })
    const res = await removeTaskDirs(fx.root, ['hidden-lender'], { lenders: () => index.lenders() })
    expect(res.removed).toEqual([])
    expect(res.kept).toEqual([{ taskId: 'hidden-lender', reasons: ['a repo in task directory hidden-borrower borrows its objects (node_modules/pkg/.git/objects)'] }])
    expect(git(path.join(borrowerDir, 'b'), 'log', '-1', '--format=%s').trim()).toBe('seed')
  })
})

describe('the edges of a stopped sweep', () => {
  /** An lsof that never answers by itself: only the kill ends it. */
  const silentLsof = () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), killed: false,
      kill: () => { child.killed = true; child.emit('close', null, 'SIGTERM'); return true },
    })
    return { child, use: { spawn: (() => child) as never } }
  }

  it("an lsof started after an update's pause asked is ended at once", async () => {
    const ac = new AbortController()
    const { child, use } = silentLsof()
    // The pause lands while readOpenPaths awaits its first fs call, after its own check and before the spawn.
    const call = readOpenPaths(fx.tmp, use, sweepStop(ac.signal, 60_000))
    ac.abort()
    // Only the kill answers: an lsof the pause missed would hold this test until it times out.
    expect(await call).toBeNull()
    expect(child.killed).toBe(true)
  })

  it('an lsof that does not answer is ended when the budget of the sweep is used up', async () => {
    const { child, use } = silentLsof()
    expect(await readOpenPaths(fx.tmp, use, sweepStop(new AbortController().signal, 300))).toBeNull()
    expect(child.killed).toBe(true)
  })

  it('a stop that lands right after a removal still prunes the worktree record of the removed directory', async () => {
    const { seed } = remote('late-stop')
    const dir = await doneDir('late-stop')
    git(seed, 'worktree', 'add', '-q', '--detach', path.join(dir, 'wt'), 'HEAD')
    const ac = new AbortController()
    const stop = sweepStop(ac.signal, 60_000)
    let asks = 0
    // The second ask is the last one before the removal: the pause lands there, after every check passed.
    const busy = () => { if (++asks === 2) ac.abort(); return false }
    const res = await removeTaskDirs(fx.root, ['late-stop'], { busy, git: gitRunnerWith({}, stop), stop })
    expect(res.removed).toEqual(['late-stop'])
    expect(git(seed, 'worktree', 'list', '--porcelain')).not.toContain(path.join(dir, 'wt'))
    expect(fs.existsSync(path.join(seed, '.git', 'worktrees', 'wt'))).toBe(false)
  })
})

describe('a borrow record is trusted only for the folder it walked, and only once', () => {
  it('a record walked "in the future" (the clock was set back) is walked again', async () => {
    await doneDir('plain-a')
    await doneDir('plain-b')
    const file = path.join(fx.root, '.walnut-borrow-index.json')
    expect((await createBorrowIndex(fx.root, { now: walkClock, file }).lenders())?.walked).toBe(2)
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { records: Record<string, { walkedAt: number }> }
    for (const r of Object.values(data.records)) r.walkedAt = Date.now() + 3_600_000
    fs.writeFileSync(file, JSON.stringify(data))
    expect((await createBorrowIndex(fx.root, { now: walkClock, file }).lenders())?.walked).toBe(2)
  })

  it('another folder moved in under the same name, with old times, is walked again', async () => {
    const { bare } = remote('swap')
    const lender = await doneDir('swap-lender')
    git(lender, 'clone', '-q', bare, path.join(lender, 'app'))
    await doneDir('swap-borrower')
    const file = path.join(fx.root, '.walnut-borrow-index.json')
    const first = await createBorrowIndex(fx.root, { now: walkClock, file }).lenders()
    expect(first?.lenders.size).toBe(0)
    // Made elsewhere, borrowing from the lender, with every time put back to a month ago.
    const elsewhere = path.join(fx.tmp, 'elsewhere')
    const moved = (await ensureTaskDir(elsewhere, 'swap-borrower', undefined, OLD))!
    git(moved, 'clone', '-q', '--shared', path.join(lender, 'app'), path.join(moved, 'b'))
    fs.renameSync(path.join(fx.root, 'swap-borrower'), path.join(fx.tmp, 'gone'))
    fs.renameSync(moved, path.join(fx.root, 'swap-borrower'))
    // After the move: on some file systems a folder moved to a new parent reads as changed.
    const swapped = path.join(fx.root, 'swap-borrower')
    for (const p of [path.join(swapped, 'b'), swapped]) fs.utimesSync(p, OLD, OLD)
    const next = await createBorrowIndex(fx.root, { now: walkClock, file }).lenders()
    expect(next?.walked).toBe(1)
    expect([...next!.lenders.values()]).toEqual([new Set(['swap-borrower'])])
  })
})
