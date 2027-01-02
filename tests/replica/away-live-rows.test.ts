/** The row a reader gets of a session on this host while the primary is away: what runs now, over what the copy said (replica/away-live-rows.ts). */
import { describe, expect, it } from 'vitest'
import { liveSessionOf, withLiveSession } from '../../src/replica/away-live-rows.js'
import type { SessionRecord } from '../../src/core/types.js'

const SID = 'sid-bed', AT = '2026-12-20T12:00:00.000Z'
const row = (over: Partial<SessionRecord> = {}): SessionRecord => ({
  claudeSessionId: SID, taskId: 'bed-1', project: 'Garden beds', process_status: 'running', mode: 'bypass', startedAt: AT, lastActiveAt: AT, messageCount: 1, host: 'devbox',
  activity: 'Raking', pendingPermission: { requestId: 'rq-old', receivedAt: AT }, ...over,
} as SessionRecord)
const stop = (over: Record<string, unknown> = {}) => ({ id: 's-1', at: AT, by: 'human', how: 'session', ...over })

describe('the row of a session on this host', () => {
  it('says what runs now, and drops what the copy said of a turn that is over', () => {
    const now = withLiveSession(row(), liveSessionOf({ state: 'idle', lastTurn: 'completed', lastActiveAt: '2026-12-20T13:00:00.000Z' }))
    expect(now).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed', lastActiveAt: '2026-12-20T13:00:00.000Z' })
    expect([now.activity, now.pendingPermission]).toEqual([undefined, undefined])
    expect(withLiveSession(row(), liveSessionOf({ state: 'idle', lastTurn: 'interrupted' })).status_reason).toBe('turn_interrupted')
    expect(withLiveSession(row(), liveSessionOf({ state: 'idle', lastTurn: 'failed' })).status_reason).toBe('api_error')
    // How it ended is not known here (folded by an older process manager): what the copy said of it stays.
    expect(withLiveSession(row({ process_status: 'idle', status_reason: 'turn_interrupted' } as Partial<SessionRecord>), liveSessionOf({ state: 'idle' })).status_reason).toBe('turn_interrupted')
    expect(withLiveSession(row(), liveSessionOf({ state: 'idle', prompt: { requestId: 'rq-new', toolName: 'Bash' } })).pendingPermission).toMatchObject({ requestId: 'rq-new', toolName: 'Bash' })
  })

  it('names who stopped it: a person\'s waits for them, an agent\'s does not', () => {
    const theirs = withLiveSession(row(), liveSessionOf({ state: 'stopped', stop: stop() }))
    expect(theirs).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', personStop: { id: 's-1', by: 'person', how: 'session' }, stopRequest: { id: 's-1', by: 'human', state: 'confirmed' } })
    const agents = withLiveSession(row(), liveSessionOf({ state: 'stopped', stop: stop({ by: 'task:lead' }) }))
    expect(agents).toMatchObject({ status_reason: 'expected_teardown', endCause: { by: 'task:lead', why: 'asked' } })
    expect(agents.personStop).toBeUndefined()
    expect(withLiveSession(row(), liveSessionOf({ state: 'idle', lastTurn: 'interrupted', stop: stop({ how: 'turn' }) }))).toMatchObject({ process_status: 'idle', personStop: { how: 'turn', by: 'person' } })
    // Nobody signed it: it waits for a person all the same, as the primary keeps one.
    expect(withLiveSession(row(), liveSessionOf({ state: 'stopped', stop: { id: 's-1', at: AT, how: 'session' } })).personStop).toMatchObject({ by: 'unknown' })
  })

  it('a session this host judges, and one nothing is known of, are left as they are', () => {
    const own = row({ judge: 'host' } as Partial<SessionRecord>), other = row()
    expect(withLiveSession(own, liveSessionOf({ state: 'stopped' }))).toBe(own)
    expect(withLiveSession(other, undefined)).toBe(other)
  })
})
