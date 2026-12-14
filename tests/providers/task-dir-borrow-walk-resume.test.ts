/**
 * A borrow walk too big for one call (src/providers/task-dir-borrow-index.ts) goes on in the next
 * from where it stopped, and only while its directory shows no sign of change.
 *
 * 2026-12-13, a dev host: two task directories held 431,547 and 601,426 folders (a workspace's
 * build output, no repo in it). Each walk ran past a fixed 400,000-folder budget and was thrown
 * away, so both read "borrows not known" on every call: every prune kept all 200 of its
 * directories, and every removal spent its whole budget walking them again before it looked at one.
 * Pinned:
 *  - the walk's cursor is kept (on disk too) and each call goes on from it, until the directory is known,
 *    a borrower deep inside it included;
 *  - a use of the directory since the walk began, or a live session in it, starts the walk over;
 *  - a call walks only within its share (`walkMs`), and answers the rest from their records.
 *
 * MACHINE SAFETY: every path is inside a fresh temp dir (task-dir-sweep-fixture.ts).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createBorrowIndex, ensureTaskDir } from '../../src/providers/task-dir-core.js'
import { CHANGE_CLOCK_SLACK_MS, type BorrowFs } from '../../src/providers/task-dir-borrow-index.js'
import { useSweepFixture, walkClock } from './task-dir-sweep-fixture.js'

const { fx, git, remote, doneDir } = useSweepFixture()

const indexFile = () => path.join(fx.root, '.walnut-borrow-index.json')
const walkedSoFar = (name: string): number | undefined =>
  (JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as { walks?: Record<string, { walked: number }> }).walks?.[name]?.walked

/** A task directory of 30 empty folders and a clone borrowing from `lender` deep inside it. */
async function bigBorrower(name: string, lenderRepo: string): Promise<string> {
  const dir = await doneDir(name)
  for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(dir, `d${i}`))
  const deep = path.join(dir, 'd7', 'a', 'b')
  fs.mkdirSync(deep, { recursive: true })
  git(deep, 'clone', '-q', '--shared', lenderRepo, path.join(deep, 'borrower'))
  return dir
}

describe('a borrow walk too big for one call', () => {
  it('goes on in the next call from where it stopped, until the directory is known, its deep borrower included', async () => {
    const { bare } = remote('resume')
    const lender = await doneDir('resume-lender')
    git(lender, 'clone', '-q', bare, path.join(lender, 'app'))
    // The lender first, alone and whole, so the calls below walk only the big directory.
    expect((await createBorrowIndex(fx.root, { now: walkClock, file: indexFile() }).lenders())?.unknown).toEqual([])
    const index = createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, file: indexFile() })
    await bigBorrower('resume-big', path.join(lender, 'app'))
    const seen: number[] = []
    let answer = await index.lenders()
    for (let call = 0; call < 20 && answer?.unknown.length; call++) {
      expect(answer.continuing).toEqual(['resume-big'])
      seen.push(walkedSoFar('resume-big')!)
      answer = await index.lenders()
    }
    expect(answer?.unknown).toEqual([])
    // Every call read only new folders: 12 more each time, never from the start again.
    expect(seen.length).toBeGreaterThan(1)
    expect(seen).toEqual(seen.map((_, i) => 12 * (i + 1)))
    expect([...answer!.lenders.values()]).toEqual([new Set(['resume-big'])])
    expect(walkedSoFar('resume-big')).toBeUndefined()
  })

  it('a new Walnut server goes on from the cursor kept on disk', async () => {
    await doneDir('disk-small')
    expect((await createBorrowIndex(fx.root, { now: walkClock, file: indexFile() }).lenders())?.unknown).toEqual([])
    const big = await doneDir('disk-big')
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(big, `d${i}`))
    await createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, file: indexFile() }).lenders()
    expect(walkedSoFar('disk-big')).toBe(12)
    await createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, file: indexFile() }).lenders()
    expect(walkedSoFar('disk-big')).toBe(24)
  })

  it('a use since the walk began starts it over, and a live session in it keeps no cursor', async () => {
    const big = await doneDir('used-big')
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(big, `d${i}`))
    const index = createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, file: indexFile() })
    await index.lenders()
    expect(walkedSoFar('used-big')).toBe(12)
    // A session started in it after the walk began (a time later than any the walk can have).
    await ensureTaskDir(fx.root, 'used-big', undefined, new Date(Date.now() + 60_000))
    await index.lenders()
    expect(walkedSoFar('used-big')).toBe(12)

    const live = createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, file: path.join(fx.tmp, 'live.json') })
    const answer = await live.lenders({ busy: () => true })
    expect(answer?.unknown).toEqual(['used-big'])
    expect(answer?.continuing).toEqual([])
  })

  it('a change stamped by a clock that trails the walk start is still seen; one well before it holds', async () => {
    const dir = await doneDir('lagging')
    const index = createBorrowIndex(fx.root, { now: walkClock, file: indexFile() })
    expect((await index.lenders())?.walked).toBe(1)
    const walkedAt = (): number =>
      (JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as { records: Record<string, { walkedAt: number }> }).records.lagging!.walkedAt
    // A change after the walk began, stamped by a coarse kernel clock or a whole-second file system:
    // its folder time reads a little before the walk began.
    const lag = new Date(walkedAt() - CHANGE_CLOCK_SLACK_MS / 2)
    fs.utimesSync(dir, lag, lag)
    expect((await index.lenders())?.walked).toBe(1)
    const old = new Date(walkedAt() - CHANGE_CLOCK_SLACK_MS * 2)
    fs.utimesSync(dir, old, old)
    expect((await index.lenders())?.walked).toBe(0)
  })

  it('a change only one folder down (a clone made in <dir>/x) is a sign too', async () => {
    const dir = await doneDir('one-down')
    fs.mkdirSync(path.join(dir, 'x'))
    const old = new Date(Date.now() - 60_000)
    for (const p of [path.join(dir, 'x'), dir]) fs.utimesSync(p, old, old)
    const index = createBorrowIndex(fx.root, { now: walkClock, file: indexFile() })
    expect((await index.lenders())?.walked).toBe(1)
    expect((await index.lenders())?.walked).toBe(0)
    const later = new Date(walkClock())
    fs.utimesSync(path.join(dir, 'x'), later, later)
    expect((await index.lenders())?.walked).toBe(1)
  })

  it('a call walks only within its share, and answers the rest from their records', async () => {
    await doneDir('known-task')
    const index = createBorrowIndex(fx.root, { now: walkClock, file: indexFile() })
    expect((await index.lenders())?.walked).toBe(1)
    await doneDir('new-task')
    const answer = await index.lenders({ walkMs: 0 })
    expect(answer?.walked).toBe(0)
    expect(answer?.unknown).toEqual(['new-task'])
    expect((await index.lenders())?.unknown).toEqual([])
  })

  it('what a walk under way has found already keeps its lenders, in the call that stops it and in one that does not reach it', async () => {
    const { bare } = remote('partial')
    const lender = await doneDir('partial-lender')
    git(lender, 'clone', '-q', bare, path.join(lender, 'app'))
    expect((await createBorrowIndex(fx.root, { now: walkClock, file: indexFile() }).lenders())?.unknown).toEqual([])
    const big = await doneDir('partial-big')
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(big, `a${String(i).padStart(2, '0')}`))
    // Read in name order, last name first: the borrower is found early, the 30 folders are left.
    git(big, 'clone', '-q', '--shared', path.join(lender, 'app'), path.join(big, 'zz-borrower'))
    const sorted: BorrowFs = {
      readdir: async (d) => (await fs.promises.readdir(d, { withFileTypes: true })).sort((x, y) => x.name.localeCompare(y.name)),
      stat: (p) => fs.promises.stat(p), lstat: (p) => fs.promises.lstat(p), readFile: (p) => fs.promises.readFile(p, 'utf8'),
    }
    const index = createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, fs: sorted, file: indexFile() })
    let partial = 0
    for (let call = 0; call < 20; call++) {
      const answer = await index.lenders()
      if (!answer?.unknown.length) break
      const found = (JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as { walks: Record<string, { targets: string[] }> }).walks['partial-big']?.targets ?? []
      if (found.length === 0) continue
      partial++
      expect([...answer.lenders.values()]).toEqual([new Set(['partial-big'])])
      // A call whose share is spent before it reaches the walk still counts what it found.
      expect([...(await index.lenders({ walkMs: 0 }))!.lenders.values()]).toEqual([new Set(['partial-big'])])
    }
    expect(partial).toBeGreaterThan(0)
  })

  it('a cursor too big to keep is dropped: that walk starts over next call', async () => {
    const big = await doneDir('wide-big')
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(big, `d${i}`))
    const answer = await createBorrowIndex(fx.root, { now: walkClock, walkDirs: 12, maxCursorStack: 5, file: indexFile() }).lenders()
    expect(answer?.unknown).toEqual(['wide-big'])
    expect(answer?.continuing).toEqual([])
    expect(walkedSoFar('wide-big')).toBeUndefined()
  })

  it("the Walnut server gives the walk half of what is left of the sweep's budget, never all of it", () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    expect(src).toMatch(/taskDirBorrows\.lenders\(\{[^}]*walkMs: \(stop\.remainingMs\?\.\(\) \?\? 0\) \/ 2 \}\)/)
  })
})
