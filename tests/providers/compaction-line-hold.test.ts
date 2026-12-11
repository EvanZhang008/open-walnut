/**
 * A line waiting in a CLI that compacts says so at once (src/providers/compaction-line-hold.ts,
 * experiment compaction_hold_note). 2026-12-11: four of his lines waited 67 to 165 s behind a
 * 161 s auto-compaction with nothing under them, and he asked "isn't the reply immediate?".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-compaction-hold'))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { enqueueMessage, resetCache } from '../../src/core/session-message-queue.js'
import { heldRows, resetLineConsumption } from '../../src/providers/line-consumption.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { CompactionLineHold } from '../../src/providers/compaction-line-hold.js'
import { COMPACTION_HOLD_REASON } from '../../src/core/stream/compaction-notice.js'

const ROOT = resolve(import.meta.dirname, '..', '..')
const flush = () => new Promise((r) => setTimeout(r, 30))

describe('CompactionLineHold', () => {
  const rig = (enabled = true) => {
    const rows = new Set<string>()
    const holds: string[][] = []
    const releases: string[][] = []
    const hold = new CompactionLineHold({
      enabled: async () => enabled,
      waitingRows: () => [...rows],
      hold: (ids, reason) => { expect(reason).toBe(COMPACTION_HOLD_REASON); holds.push(ids) },
      release: (ids) => { releases.push(ids) },
    })
    return { hold, rows, holds, releases }
  }

  it('holds the lines already waiting when a compaction starts, and each new one once', async () => {
    const r = rig()
    r.rows.add('row-1')
    r.hold.started()
    await flush()
    expect(r.holds).toEqual([['row-1']])
    r.hold.started()
    r.rows.add('row-2')
    r.hold.lineQueued()
    await flush()
    expect(r.holds).toEqual([['row-1'], ['row-2']])
    r.hold.ended()
    expect(r.releases).toEqual([['row-1', 'row-2']])
  })

  it('says nothing outside a compaction, with the switch off, or for a read that comes back after the end', async () => {
    const off = rig(false)
    off.rows.add('row-1')
    off.hold.started()
    await flush()
    expect(off.holds).toEqual([])
    const r = rig()
    r.rows.add('row-1')
    r.hold.lineQueued()
    await flush()
    expect(r.holds).toEqual([])
    r.hold.started()
    r.hold.ended()
    await flush()
    expect(r.holds).toEqual([])
    expect(r.releases).toEqual([])
  })
})

let seq = 0
let SID = ''
beforeEach(async () => {
  SID = `30000000-0000-4000-8000-0000000c1${String(++seq).padStart(3, '0')}`
  closeDb()
  _resetSessionTrackerForTesting()
  resetLineConsumption()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await createSessionRecord(SID, `cmp-task-${SID}`, 'test', WALNUT_HOME, { initialProcessStatus: 'running' })
  await updateConfig({ experimental: { compaction_hold_note: true } } as never)
})

afterEach(async () => {
  bus.clear()
  resetCache()
  resetLineConsumption()
  closeDb()
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
})

/** A process running a turn, in the real session wrapper, and every delivery-held event. */
function runningProcess(sid: string) {
  const writes: Array<{ uuid?: string }> = []
  const transport = {
    writeMessage: async (_m: string, o?: { uuid?: string; onDispatch?: () => void }) => { o?.onDispatch?.(); writes.push({ uuid: o?.uuid }); return true },
    writeRaw: () => true, renameForSession: () => {}, writeSyntheticUserEvent: () => {}, deletePipe: () => {},
    stopTail: () => {}, flushTail: () => {}, kill: () => {}, stop: async () => {}, hasPipe: true, fileSize: 0, pid: 6262,
  }
  const session = new ClaudeCodeSession(`cmp-task-${sid}`, 'test', '/bin/true')
  Object.assign(session, {
    claudeSessionId: sid, _transport: transport, _processStatus: 'running', _active: true, pid: 6262,
    _sawCommandLifecycle: true, _initSeenThisProcess: true, _turnResultEmitted: false,
  })
  const runner = new SessionRunner('/bin/true')
  const internals = runner as unknown as { sessions: Map<string, ClaudeCodeSession>; injectMidTurn(sid: string): Promise<void> }
  internals.sessions.set(`cmp-task-${sid}`, session)
  const held: Array<{ messageIds: string[]; reason: string }> = []
  bus.subscribe('main-ai', (e) => {
    if (e.name === EventNames.SESSION_DELIVERY_HELD) held.push(e.data as { messageIds: string[]; reason: string })
  })
  const line = (o: Record<string, unknown>) => (session as unknown as { handleStreamLine(l: string): void }).handleStreamLine(JSON.stringify(o))
  return {
    internals, writes, held,
    lifecycle: (uuid: string, state: string) => line({ type: 'command_lifecycle', command_uuid: uuid, state }),
    compacting: (n: number) => line({ type: 'system', subtype: 'status', status: 'compacting', session_id: sid, uuid: `ka-${n}` }),
    boundary: () => line({ type: 'system', subtype: 'compact_boundary', session_id: sid, uuid: 'boundary-1', compact_metadata: { trigger: 'auto', pre_tokens: 468758, post_tokens: 52165 } }),
  }
}

describe('a line written while the session compacts', () => {
  it('is held with the compaction reason as soon as the CLI names it queued, and let go at the boundary', async () => {
    const p = runningProcess(SID)
    p.compacting(1)
    await enqueueMessage(SID, 'why such a large gap?', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    expect(p.writes).toHaveLength(1)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    await vi.waitFor(() => expect(p.held.filter((h) => h.reason === COMPACTION_HOLD_REASON)).toHaveLength(1))
    const ids = p.held.find((h) => h.reason === COMPACTION_HOLD_REASON)!.messageIds
    expect(ids).toHaveLength(1)
    expect(heldRows(SID)?.get(ids[0])).toBe(COMPACTION_HOLD_REASON)
    // A keep-alive of the same compaction tells nothing again.
    p.compacting(2)
    await flush()
    expect(p.held.filter((h) => h.reason === COMPACTION_HOLD_REASON)).toHaveLength(1)
    p.boundary()
    expect(heldRows(SID)?.get(ids[0])).toBeUndefined()
  })

  it('a line already waiting when the compaction starts is held then', async () => {
    const p = runningProcess(SID)
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    await flush()
    expect(p.held.filter((h) => h.reason === COMPACTION_HOLD_REASON)).toHaveLength(0)
    p.compacting(1)
    await vi.waitFor(() => expect(p.held.filter((h) => h.reason === COMPACTION_HOLD_REASON)).toHaveLength(1))
  })

  it('with the experiment off, nothing is held', async () => {
    await updateConfig({ experimental: { compaction_hold_note: false } } as never)
    const p = runningProcess(SID)
    p.compacting(1)
    await enqueueMessage(SID, 'quick question', { sentBy: 'person' })
    await p.internals.injectMidTurn(SID)
    p.lifecycle(p.writes[0].uuid!, 'queued')
    await flush()
    expect(p.held.filter((h) => h.reason === COMPACTION_HOLD_REASON)).toHaveLength(0)
  })
})

describe('every way a compaction ends lets its lines go (ratchet)', () => {
  const src = readFileSync(join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')
  it('each place that closes the compaction notice also ends the hold, and each start opens it', () => {
    const closes = src.match(/this\._compactionNoticeOpen = false\n/g) ?? []
    const ends = src.match(/this\._compactionHold\.ended\(\)/g) ?? []
    expect(closes.length).toBeGreaterThan(0)
    expect(ends.length).toBe(closes.length)
    expect(src).toContain("this._activity = 'compacting context'\n            if (!this._isHistoryLine()) this._compactionHold.started()")
    expect(src).toContain('if (!this._isHistoryLine()) this._compactionHold.lineQueued()')
  })

  it('the web shows the note on a delivered bubble and drops it at the compaction outcome', () => {
    const web = readFileSync(join(ROOT, 'web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(web).toContain("(m.status === 'delivered' && (heldIds.get(m.queueId) ?? m.heldReason) === COMPACTION_HOLD_REASON)")
    expect(web).toContain("d.variant === 'compact' && !d.progress")
  })
})
