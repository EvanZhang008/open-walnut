/**
 * What a host's rows frame costs the leader to apply (session-tracker applyHostChannelBatch with a
 * `snapshot`). A host sends one at every link whose position its log no longer holds, which on the
 * Mac is every wake from sleep, naming every row the host runs. Two classes made each frame read
 * the host's whole share of the store (2026-12-11: 5,010 rows of one host, 824 its own, two frames
 * per wake, about 37 MB of row text read one row at a time):
 *
 *   - the pass over the rows the frame does not name read every row of the host whole only to keep
 *     the ones the host judges; it now finds those in SQL, so a row the leader judges is never read;
 *   - a named row the frame left as stored was still noted as written, so the section's settle read
 *     it whole again into the snapshot; a write that changed nothing notes no row.
 *
 * Counted per statement execution (src/lib/sqlite.ts setSqliteCallObserver), so a new full-row read
 * per host row fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rows-frame-reads'))

import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, listSessions } from '../../../src/core/session-tracker.js'
import { applyHanded } from '../../helpers/handed-rows.js'
import { closeDb } from '../../../src/core/session-db.js'
import { setSqliteCallObserver } from '../../../src/lib/sqlite.js'
import { setOwnRowListener } from '../../../src/core/session-channel/row-hook.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import type { SessionRecord } from '../../../src/core/types.js'

const HOST = 'devbox'
const LEGACY = 30
const OWN = 4
const born = (sid: string, extra: Partial<SessionRecord> = {}): Record<string, unknown> => ({
  claudeSessionId: sid, taskId: '', project: 'p', process_status: 'idle', mode: 'default', host: HOST, judge: 'host',
  startedAt: '2026-12-10T00:00:00.000Z', lastActiveAt: '2026-12-10T00:00:00.000Z', messageCount: 3, title: 'From host',
  statusRevision: 1, statusUpdatedAt: '2026-12-10T00:00:00.000Z', ...extra,
})
const own = Array.from({ length: OWN }, (_, i) => `own-${i}`)

/** Statement executions by SQL text while `fn` runs. */
async function counted(fn: () => Promise<unknown>): Promise<Map<string, number>> {
  const runs = new Map<string, number>()
  setSqliteCallObserver({
    begin: () => null,
    end: (source) => { const k = source.replace(/\s+/g, ' ').trim(); runs.set(k, (runs.get(k) ?? 0) + 1) },
  })
  try { await fn() } finally { setSqliteCallObserver(null) }
  return runs
}
const wholeRowReads = (runs: Map<string, number>): number => runs.get('SELECT * FROM sessions WHERE claude_session_id = ?') ?? 0
const patchReads = (runs: Map<string, number>): number =>
  [...runs].filter(([sql]) => sql.startsWith('SELECT * FROM sessions WHERE claude_session_id IN (')).reduce((n, [, c]) => n + c, 0)

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  // The host's legacy rows the leader judges (no `judge: 'host'`), and the rows the host runs.
  for (let i = 0; i < LEGACY; i++) await createSessionRecord(`legacy-${i}`, '', 'p', '/w', { host: HOST, title: `Legacy ${i}` })
  await applyHanded({ hostId: HOST, rows: own.map((sid, i) => ({ sid, born: true, patch: born(sid), seq: i + 1 })), renames: [], cursor: { logId: 'L1', seq: OWN } })
  await listSessions() // the snapshot is current: a patch, not a scan, follows the frame
})
afterEach(() => {
  setSqliteCallObserver(null)
  setOwnRowListener(null)
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a rows frame reads only the rows the host runs', () => {
  it('an unchanged frame reads each named row once and none of the host\'s legacy rows, and re-reads nothing into the snapshot', async () => {
    const frame = () => applyHanded({
      hostId: HOST, rows: own.map((sid) => ({ sid, born: true, patch: born(sid) })), renames: [], cursor: { logId: 'L1', seq: OWN },
      snapshot: { at: OWN + 1, gone: [] },
    })
    let result: Awaited<ReturnType<typeof frame>> | undefined
    const runs = await counted(async () => { result = await frame() })
    expect(result!.written.sort()).toEqual([...own].sort())
    expect(result!.removed).toEqual([])
    expect(result!.orphaned).toEqual([])
    // One whole read per named row (its merge), never one per row of the host.
    expect(wholeRowReads(runs)).toBeLessThanOrEqual(OWN)
    expect(patchReads(runs)).toBe(0)
    // The legacy rows are the leader's and stay as they were.
    for (let i = 0; i < LEGACY; i++) expect((await getSessionByClaudeId(`legacy-${i}`))?.title).toBe(`Legacy ${i}`)
  })

  it('a frame that changes a row still patches that row into the snapshot', async () => {
    const runs = await counted(() => applyHanded({
      hostId: HOST, rows: own.map((sid, i) => ({ sid, born: true, patch: born(sid, i === 0 ? { messageCount: 9 } : {}) })), renames: [], cursor: { logId: 'L1', seq: OWN },
      snapshot: { at: OWN + 1, gone: [] },
    }))
    expect(patchReads(runs)).toBe(1)
    const rows = await listSessions()
    expect(rows.find((r) => r.claudeSessionId === 'own-0')).toMatchObject({ messageCount: 9 })
    expect(rows.find((r) => r.claudeSessionId === 'own-1')).toMatchObject({ messageCount: 3 })
  })

  it('a row the host runs that the frame does not name is still found and marked stopped', async () => {
    await applyHanded({ hostId: HOST, rows: [{ sid: 'own-live', born: true, patch: born('own-live', { process_status: 'running', pid: 4242 }), seq: OWN + 1 }], renames: [], cursor: { logId: 'L1', seq: OWN + 1 } })
    const r = await applyHanded({
      hostId: HOST, rows: own.map((sid) => ({ sid, born: true, patch: born(sid) })), renames: [], cursor: { logId: 'L1', seq: OWN + 1 },
      snapshot: { at: OWN + 2, gone: [] },
    })
    expect(r.orphaned).toEqual(['own-live'])
    expect(await getSessionByClaudeId('own-live')).toMatchObject({ process_status: 'stopped', status_reason: 'orphan_no_pid' })
    for (let i = 0; i < LEGACY; i++) expect((await getSessionByClaudeId(`legacy-${i}`))?.process_status).not.toBe('stopped')
  })

  it('a server whose row hook listens (a host that runs its sessions) still hears a write that changed nothing', async () => {
    const heard: string[] = []
    setOwnRowListener((row) => { heard.push(row.claudeSessionId) })
    await applyHanded({
      hostId: HOST, rows: own.map((sid) => ({ sid, born: true, patch: born(sid) })), renames: [], cursor: { logId: 'L1', seq: OWN },
      snapshot: { at: OWN + 1, gone: [] },
    })
    expect(heard.sort()).toEqual([...own].sort())
  })
})
