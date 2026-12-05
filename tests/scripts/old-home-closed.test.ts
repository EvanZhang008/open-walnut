/** The rehearsal reads the old home once the old server's stores are closed, not in the milliseconds of their closing (scripts/leader-switch/old-home-closed.ts). */
import { describe, expect, it } from 'vitest'
import { OPEN_DB_FILE, waitOldHomeClosed } from '../../scripts/leader-switch/old-home-closed.js'

const seq = (...answers: Array<string[] | null | Error>) => {
  let i = 0
  return async () => { const a = answers[Math.min(i++, answers.length - 1)]!; if (a instanceof Error) throw a; return a }
}
const fast = { everyMs: 1, sleep: async () => {} }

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

  it('gives up at its bound and names what was still open', async () => {
    const r = await waitOldHomeClosed(async () => ['sessions.sqlite-wal', 'a.md'], { boundMs: 20, everyMs: 5 })
    expect(r).toMatchObject({ closed: false, open: ['sessions.sqlite-wal'] })
  })

  it('names exactly the files of an open database', () => {
    expect(['a.sqlite-wal', 'x/b.sqlite-shm', 'c.sqlite-journal'].every((f) => OPEN_DB_FILE.test(f))).toBe(true)
    expect(['a.sqlite', 'wal.md', 'a.sqlite-wal.bak', 'tasks.json'].some((f) => OPEN_DB_FILE.test(f))).toBe(false)
  })
})
