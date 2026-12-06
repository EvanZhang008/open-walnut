/** The rehearsal reads the old home once the old server's stores are closed, not in the milliseconds of their closing (scripts/leader-switch/old-home-closed.ts). */
import { describe, expect, it } from 'vitest'
import { OPEN_DB_FILE, waitOldHomeClosed } from '../../scripts/leader-switch/old-home-closed.js'

const seq = (...answers: Array<string[] | null | Error>) => {
  let i = 0
  return async () => { const a = answers[Math.min(i++, answers.length - 1)]!; if (a instanceof Error) throw a; return a }
}
const fast = { everyMs: 1, sleep: async () => {} }
/** Longer than any test's timeout: only the settle path can end a wait given this bound. */
const BOUND_OUTLASTS_TEST = 30 * 60_000

describe('waitOldHomeClosed', () => {
  it('waits while a database still has its -wal, -shm or journal file, and is done when none is left', async () => {
    const r = await waitOldHomeClosed(seq(['usage.sqlite', 'usage.sqlite-wal'], ['usage.sqlite', 'tasks/tasks.sqlite-shm'], ['usage.sqlite', 'tasks/tasks.sqlite']), fast)
    expect(r).toMatchObject({ closed: true, open: [] })
  })

  it('is done at once for a home that holds none', async () => {
    let calls = 0
    const r = await waitOldHomeClosed(async () => { calls++; return ['usage.sqlite', 'notes/a.md'] }, fast)
    expect(calls).toBe(1)
    expect(r.closed).toBe(true)
  })

  it('does not take an unreadable home for a closed one', async () => {
    const r = await waitOldHomeClosed(seq(null, new Error('walk failed'), ['usage.sqlite']), fast)
    expect(r.closed).toBe(true)
    expect(await waitOldHomeClosed(async () => null, { boundMs: 20, everyMs: 5 })).toMatchObject({ closed: false })
  })

  it('a plugin database that stays open (reopened by its own process) does not hold the read for the whole bound: once the files left have not changed for the settle time, the stores are closed', async () => {
    const r = await waitOldHomeClosed(async () => ['usage.sqlite', 'plugin-data/mail/plugin.sqlite-wal', 'plugin-data/mail/plugin.sqlite-shm'], { boundMs: BOUND_OUTLASTS_TEST, everyMs: 2, settleMs: 30 })
    // The bound outlasts the test's own timeout, so a wait that held for it fails the test by timing out.
    expect(r.closed).toBe(true)
    expect(r.open).toEqual(['plugin-data/mail/plugin.sqlite-shm', 'plugin-data/mail/plugin.sqlite-wal'])
  })

  it('does not call the stores closed while the files left are still changing (the closes are going on)', async () => {
    const lists = [['a.sqlite-wal', 'b.sqlite-wal', 'c.sqlite-wal'], ['b.sqlite-wal', 'c.sqlite-wal'], ['c.sqlite-wal']]
    let i = 0
    const r = await waitOldHomeClosed(async () => lists[Math.min(i++, lists.length - 1)]!, { boundMs: 5_000, everyMs: 2, settleMs: 40 })
    expect(i).toBeGreaterThan(3)
    expect(r).toMatchObject({ closed: true, open: ['c.sqlite-wal'] })
  })

  it('gives up at its bound and names what was still open (a list that keeps changing)', async () => {
    let n = 0
    const r = await waitOldHomeClosed(async () => [`${n++}.sqlite-wal`], { boundMs: 30, everyMs: 5, settleMs: 1_000 })
    expect(r.closed).toBe(false)
    expect(r.open).toHaveLength(1)
  })

  it('names exactly the files of an open database', () => {
    expect(['a.sqlite-wal', 'x/b.sqlite-shm', 'c.sqlite-journal'].every((f) => OPEN_DB_FILE.test(f))).toBe(true)
    expect(['a.sqlite', 'wal.md', 'a.sqlite-wal.bak', 'tasks.json'].some((f) => OPEN_DB_FILE.test(f))).toBe(false)
  })
})
