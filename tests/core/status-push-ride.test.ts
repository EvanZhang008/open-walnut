/**
 * A status line for an asker that is not running rides its next message, through the real
 * sendMessageToSession (session-message-queue.ts), in the same queue row: never a row of its own,
 * which a restart or a host reconnect would dispatch and so wake the asker. Told once.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-status-ride') }
})

import { resetCache, sendMessageToSession, getQueue, deleteMessage } from '../../src/core/session-message-queue.js'
import { createSessionRecord, updateSessionRecord, getSessionByClaudeId, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { LIVE_STATE_CLOSE, LIVE_STATE_CLOSE_SHORT } from '../../src/core/sessions/status-riding.js'
import { _rideForTest, pendingStatusNote, stopStatusPush } from '../../src/core/sessions/status-push.js'

const SID = 'aaaaaaaa-1111-4222-8333-444444444444'
const LINES_SID = 'bbbbbbbb-1111-4222-8333-444444444444'

beforeEach(async () => {
  await stopStatusPush()
  resetCache()
  _resetSessionTrackerForTesting()
  await createSessionRecord(SID, 't-asker', 'Acme', '/tmp')
})

describe('the ride-along status line', () => {
  it('goes out with the next message in its row, once, and adds no row of its own', async () => {
    _rideForTest(SID, 't-w', '- "Sign-in worker" (t-w): Needs you → Working at 17:00 UTC.')
    expect((await getQueue(SID)).length).toBe(0)
    const first = await sendMessageToSession(SID, 'hello', { source: 'ui' })
    expect(first.message).toContain('outcome="status"')
    expect(first.message).toContain('Needs you → Working')
    expect(first.message).toContain('hello')
    expect(pendingStatusNote(SID)).toBeNull()
    const second = await sendMessageToSession(SID, 'again', { source: 'ui' })
    expect(second.message).not.toContain('outcome="status"')
    expect((await getQueue(SID)).length).toBe(2)
  })

  // hints/standing-lines.ts: the note's closing sentence is whole once per conversation, then short.
  it('closes with the whole sentence once, then its short form, and whole again after a compaction or a removed row', async () => {
    // A session of its own: the store on disk outlives the test above.
    await createSessionRecord(LINES_SID, 't-asker-2', 'Acme', '/tmp')
    let n = 0
    const ride = async (): Promise<{ id: string; message: string }> => {
      _rideForTest(LINES_SID, `t-w${++n}`, `- "Sign-in worker ${n}" (t-w${n}): Needs you \u2192 Working at 17:00 UTC.`)
      const row = await sendMessageToSession(LINES_SID, `hello ${n}`, { source: 'ui' })
      expect(pendingStatusNote(LINES_SID)).toBeNull()
      return row
    }
    const whole = (m: string): boolean => m.includes(LIVE_STATE_CLOSE)
    const short = (m: string): boolean => m.includes(LIVE_STATE_CLOSE_SHORT) && !whole(m)
    expect(whole((await ride()).message)).toBe(true)
    expect(short((await ride()).message)).toBe(true)
    // A compaction: the conversation no longer holds it.
    await updateSessionRecord(LINES_SID, { lastCompactUuid: 'c-1', lastCompactAt: new Date().toISOString() })
    const afterCompact = await ride()
    expect(whole(afterCompact.message)).toBe(true)
    expect(short((await ride()).message)).toBe(true)
    // The row that carried it whole is removed unread: the next one says it whole.
    await deleteMessage(LINES_SID, afterCompact.id)
    expect(whole((await ride()).message)).toBe(true)
  })
  it('a removed row forgets the thread list given whole once, so the next message carries it whole, and keeps the other hints', async () => {
    const HELD_SID = 'cccccccc-1111-4222-8333-444444444444'
    await createSessionRecord(HELD_SID, 't-asker-3', 'Acme', '/tmp')
    const told = { send: 1, hash: 'k', at: new Date().toISOString() }
    await updateSessionRecord(HELD_SID, { hintState: { sends: 1, told: { 'threads-held': told, 'role-rules': told } } })
    const row = await sendMessageToSession(HELD_SID, 'hello', { source: 'ui' })
    // The row is removed before the session read it: whatever it carried whole may never be read.
    await deleteMessage(HELD_SID, row.id)
    const kinds = Object.keys((await getSessionByClaudeId(HELD_SID))?.hintState?.told ?? {})
    expect(kinds).not.toContain('threads-held')
    expect(kinds).toContain('role-rules')
  })
})
