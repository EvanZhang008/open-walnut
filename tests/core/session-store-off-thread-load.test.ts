/**
 * A server's full loads of the session store read their rows on a worker thread
 * (session-tracker.ts enterSessionStoreServerMode, session-store-load.ts), and what a reader gets
 * is what the in-place scan gives: the same records, and every write that landed before the read
 * answered, whoever made it.
 *
 *  - the same records as the in-place scan, on rows of every prompt shape (texts in the table, a
 *    text a build before the split left in the payload with a NULL column), with the text-rows index
 *    and without it (a host replica's copy);
 *  - this process's own writes while the worker reads (a section's patch, a bulk update): patched
 *    in after the apply, no second read;
 *  - more of them than a patch takes (a copy round): read again;
 *  - another connection's commit while the worker reads (a hook, a CLI): read again;
 *  - a reopen of the store while it reads: the read is dropped, the reader loads the new handle;
 *  - a write this process cannot name rows of (a section that ends inside an open transaction): read again;
 *  - a transaction left open on the writer when the read answers: in place, as before;
 *  - a worker that fails (the file refused to it, a read past its deadline): the reader scans in place;
 *  - commits under every read: one load, until its one deadline, then in place;
 *  - a process that never entered server mode (a hook, the CLI, a test): in place, as before.
 *
 * The worker's read is the real one; a hook (vi.mock of session-store-load.ts) runs a step before it
 * and after it answered, before the load applies it, which is when such a write lands. The load's
 * deadline is the hook's (SESSION_LOAD_DEADLINE_MS, read through the mock).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import Database from '../../src/lib/sqlite.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-off-thread-load'))
const hook = vi.hoisted(() => ({
  beforeRead: null as null | (() => (() => void)),
  afterRead: null as null | (() => Promise<void> | void),
  reads: 0,
  /** The deadline each read was given (a load's first read gets all of the load's). */
  deadlines: [] as Array<number | undefined>,
  deadlineMs: 30_000,
}))
vi.mock('../../src/core/session-store-load.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/session-store-load.js')>()
  return {
    ...real,
    get SESSION_LOAD_DEADLINE_MS() { return hook.deadlineMs },
    readSessionRowsOffThread: async (...a: Parameters<typeof real.readSessionRowsOffThread>) => {
      hook.reads++
      hook.deadlines.push(a[1])
      const undo = hook.beforeRead?.()
      let rows: Awaited<ReturnType<typeof real.readSessionRowsOffThread>>
      try { rows = await real.readSessionRowsOffThread(...a) } finally { undo?.() }
      const step = hook.afterRead
      if (step) await step()
      return rows
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb, getDb, SESSION_DB_PATH, TEXT_ROWS_INDEX } from '../../src/core/session-db.js'
import {
  _resetSessionTrackerForTesting, _sessionStoreStatsForTesting, batchUpdateSessionRecords, createSessionRecord,
  enterSessionStoreServerMode, getSessionByClaudeId, listSessions, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import type { SessionRecord } from '../../src/core/types.js'

const PROMPT = 'You are working on the garden plan. '.repeat(200)
const PERSONA = 'A careful planner. '.repeat(150)
const stats = () => _sessionStoreStatsForTesting()
const OLDER_BUILD_ROW = 's-003'
const OLDER_BUILD_PROMPT = 'an older build\'s spawn prompt'

async function wipe(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  hook.beforeRead = null
  hook.afterRead = null
  hook.reads = 0
  hook.deadlines = []
  hook.deadlineMs = 30_000
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}
beforeEach(wipe)
afterEach(wipe)

/** Rows of each prompt shape, then a start: a new connection and an empty snapshot. */
async function seed(n = 12): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const id = `s-${String(i).padStart(3, '0')}`
    ids.push(id)
    await createSessionRecord(id, `task-${i}`, 'garden', '/w', {
      ...(i % 3 === 0 ? { appliedAppendSystemPrompt: `${PROMPT}${i}` } : {}),
      ...(i % 4 === 0 ? { profile: { systemPrompt: `${PERSONA}${i}` } } : {}),
    })
  }
  // A row a build before the split wrote again: a new spawn prompt in its payload, the column NULL.
  // (A row with no text and nothing else has no payload at all, so the row is one with a prompt.)
  const db = getDb()!
  const stored = db.prepare('SELECT payload FROM sessions WHERE claude_session_id = ?').get(OLDER_BUILD_ROW) as { payload: string | null } | null
  expect(stored?.payload, 'the row an older build wrote has a payload').toBeTruthy()
  const p = JSON.parse(stored!.payload!)
  p.appliedAppendSystemPrompt = OLDER_BUILD_PROMPT
  db.prepare('UPDATE sessions SET payload = ?, prompt_text_refs = NULL WHERE claude_session_id = ?').run(JSON.stringify(p), OLDER_BUILD_ROW)
  restart()
  return ids
}

/** A start: the connection and the store cache are new; a server enters server mode. */
function restart(server = true): void {
  closeDb()
  _resetSessionTrackerForTesting()
  if (server) enterSessionStoreServerMode()
}

/** Each record without the fields the decode cache shares by identity. */
const plain = (rows: SessionRecord[]) => JSON.parse(JSON.stringify([...rows].sort((a, b) => a.claudeSessionId.localeCompare(b.claudeSessionId)))) as SessionRecord[]

/** Another connection's commit (a hook, the CLI): it moves data_version. */
function foreignWrite(id: string, title: string): void {
  const other = new Database(SESSION_DB_PATH)
  try { other.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run(title, id) } finally { other.close() }
}

describe('a server\'s full load of the session store, read off the loop thread', () => {
  for (const indexed of [true, false]) {
    it(`gives the records the in-place scan gives (${indexed ? 'with' : 'without'} the text-rows index)`, async () => {
      await seed()
      if (!indexed) getDb()!.exec(`DROP INDEX IF EXISTS ${TEXT_ROWS_INDEX}`)
      else expect(getDb()!.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(TEXT_ROWS_INDEX)).toBeTruthy()
      restart(false)
      const inPlace = plain(await listSessions())
      expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
      restart()
      const offThread = plain(await listSessions())
      expect(stats()).toMatchObject({ inPlaceLoads: 0, offThreadLoads: 1, fullScans: 1 })
      expect(offThread).toEqual(inPlace)
      // The stubs are the scan's: a list record holds no text, its whole read does.
      const r0 = offThread.find((s) => s.claudeSessionId === 's-000')!
      expect(r0.appliedAppendSystemPrompt).toBeUndefined()
      expect((await getSessionByClaudeId('s-000'))?.appliedAppendSystemPrompt).toBe(`${PROMPT}0`)
      expect((await getSessionByClaudeId(OLDER_BUILD_ROW))?.appliedAppendSystemPrompt).toBe(OLDER_BUILD_PROMPT)
    })
  }

  it('readers that come while it reads wait for the one load', async () => {
    await seed()
    const [a, b, c] = await Promise.all([listSessions(), listSessions(), listSessions()])
    expect(a.length).toBe(12)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
    expect(hook.reads).toBe(1)
    expect(stats()).toMatchObject({ fullScans: 1, offThreadLoads: 1 })
  })

  it('this process\'s writes while the worker reads are patched in, without a second read', async () => {
    await seed()
    hook.afterRead = async () => {
      hook.afterRead = null
      await updateSessionRecord('s-002', { title: 'written while the worker read' })
      await createSessionRecord('s-new', 'task-new', 'garden', '/w')
    }
    const rows = await listSessions()
    expect(rows.find((s) => s.claudeSessionId === 's-002')?.title).toBe('written while the worker read')
    expect(rows.some((s) => s.claudeSessionId === 's-new')).toBe(true)
    expect(hook.reads).toBe(1)
    expect(stats()).toMatchObject({ fullScans: 1, offThreadLoads: 1, offThreadStale: 0 })
    // The snapshot is current: the next reader reads no rows.
    await listSessions()
    expect(hook.reads).toBe(1)
  })

  it('more rows written meanwhile than a patch takes: read again, and every one is there', async () => {
    const ids = await seed(150)
    hook.afterRead = async () => {
      hook.afterRead = null
      await batchUpdateSessionRecords(ids.slice(0, 120), { activity: 'a copy round' })
    }
    const rows = await listSessions()
    expect(rows.filter((s) => s.activity === 'a copy round')).toHaveLength(120)
    expect(hook.reads).toBe(2)
    expect(stats()).toMatchObject({ offThreadStale: 1, offThreadLoads: 1, inPlaceLoads: 0 })
  })

  it('another connection\'s commit while the worker reads: read again, and the commit is there', async () => {
    await seed()
    hook.afterRead = () => { hook.afterRead = null; foreignWrite('s-003', 'a hook wrote this') }
    const rows = await listSessions()
    expect(rows.find((s) => s.claudeSessionId === 's-003')?.title).toBe('a hook wrote this')
    expect(hook.reads).toBe(2)
    expect(stats()).toMatchObject({ offThreadStale: 1, offThreadLoads: 1, inPlaceLoads: 0 })
  })

  it('a commit of another connection after a load: the next reader loads off the loop again', async () => {
    await seed()
    await listSessions()
    foreignWrite('s-004', 'after the load')
    const rows = await listSessions()
    expect(rows.find((s) => s.claudeSessionId === 's-004')?.title).toBe('after the load')
    expect(stats()).toMatchObject({ offThreadLoads: 2, externalScans: 1, inPlaceLoads: 0 })
  })

  it('the reload after another connection\'s commit, with this process\'s writes during its read: one read, the writes patched in', async () => {
    await seed()
    await listSessions()
    expect(hook.reads).toBe(1)
    foreignWrite('s-004', 'a hook wrote this')
    hook.afterRead = async () => {
      hook.afterRead = null
      for (const id of ['s-007', 's-008', 's-009']) await updateSessionRecord(id, { activity: 'a status write during the reload' })
    }
    const rows = await listSessions()
    expect(rows.find((s) => s.claudeSessionId === 's-004')?.title).toBe('a hook wrote this')
    expect(rows.filter((s) => s.activity === 'a status write during the reload')).toHaveLength(3)
    expect(hook.reads).toBe(2)
    expect(stats()).toMatchObject({ offThreadLoads: 2, offThreadStale: 0, inPlaceLoads: 0 })
  })

  it('a reopen of the store while the worker reads: that read is dropped, the reader loads the new handle', async () => {
    await seed()
    hook.afterRead = () => {
      hook.afterRead = null
      // The store's file reopened (a wipe, a restore): the next getDb opens it again, and another
      // connection commits with the reopen.
      closeDb()
      foreignWrite('s-005', 'written before the reopen')
    }
    const rows = await listSessions()
    expect(rows.length).toBe(12)
    // No committed write missing: the reopen's commit is in the snapshot.
    expect(rows.find((s) => s.claudeSessionId === 's-005')?.title).toBe('written before the reopen')
    expect(hook.reads).toBe(2)
    expect(stats()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 })
    // The snapshot is the new handle's: its own writes patch it, no read.
    await updateSessionRecord('s-005', { title: 'after the reopen' })
    expect((await listSessions()).find((s) => s.claudeSessionId === 's-005')?.title).toBe('after the reopen')
    expect(hook.reads).toBe(2)
  })

  it('a worker that fails (its file refused to it): the reader scans in place, and the next load tries the worker again', async () => {
    await seed()
    // The worker opens the file itself; the loop's connection holds it open already.
    hook.beforeRead = () => {
      hook.beforeRead = null
      fs.chmodSync(SESSION_DB_PATH, 0o000)
      return () => fs.chmodSync(SESSION_DB_PATH, 0o644)
    }
    expect((await listSessions()).length).toBe(12)
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
    foreignWrite('s-006', 'next')
    expect((await listSessions()).find((s) => s.claudeSessionId === 's-006')?.title).toBe('next')
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 1 })
  })

  it('a worker read past the load\'s deadline: the reader scans in place', async () => {
    await seed()
    // No worker starts, opens the file and reads in a millisecond.
    hook.deadlineMs = 1
    expect((await listSessions()).length).toBe(12)
    expect(hook.reads).toBe(1)
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
  })

  it('commits under every read: one load until its one deadline, then the reader scans in place', async () => {
    await seed()
    hook.deadlineMs = 400
    let n = 0
    hook.afterRead = () => { n++; foreignWrite('s-003', `commit ${n}`) }
    const rows = await listSessions()
    hook.afterRead = null
    expect(rows.find((s) => s.claudeSessionId === 's-003')?.title).toBe(`commit ${n}`)
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
    // Every read was stale but the last, which may be the one cut at the deadline.
    expect(hook.reads - stats().offThreadStale).toBeGreaterThanOrEqual(0)
    expect(hook.reads - stats().offThreadStale).toBeLessThanOrEqual(1)
    // One load: each read's deadline is what is left of the load's, so a second load would start high again.
    const loads = 1 + hook.deadlines.filter((d, i) => i > 0 && (d ?? 0) > (hook.deadlines[i - 1] ?? 0)).length
    expect(loads, `the reads' deadlines: ${hook.deadlines.join(', ')}`).toBe(1)
    expect(hook.deadlines.every((d) => typeof d === 'number' && d <= 400)).toBe(true)
  })

  it('a transaction open on the writer when the read answers: its rows cannot be named, the reader scans in place', async () => {
    await seed()
    hook.afterRead = () => { hook.afterRead = null; getDb()!.exec('BEGIN') }
    try {
      expect((await listSessions()).length).toBe(12)
    } finally {
      getDb()!.exec('COMMIT')
    }
    expect(hook.reads).toBe(1)
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
  })

  it('a process that never entered server mode (a hook, the CLI) loads in place, as before', async () => {
    await seed()
    restart(false)
    await listSessions()
    expect(hook.reads).toBe(0)
    expect(stats()).toMatchObject({ inPlaceLoads: 1, offThreadLoads: 0 })
  })

  it('a write whose rows the snapshot cannot take while the worker reads (a section that ends inside an open transaction): read again', async () => {
    await seed()
    hook.afterRead = async () => {
      hook.afterRead = null
      const db = getDb()!
      db.exec('BEGIN')
      try { await updateSessionRecord('s-002', { title: 'written in an open transaction' }) } finally { db.exec('COMMIT') }
    }
    const rows = await listSessions()
    expect(rows.find((s) => s.claudeSessionId === 's-002')?.title).toBe('written in an open transaction')
    expect(hook.reads).toBe(2)
    expect(stats()).toMatchObject({ offThreadStale: 1, offThreadLoads: 1, inPlaceLoads: 0 })
  })
})
