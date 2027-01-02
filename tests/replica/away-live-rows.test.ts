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

  it('says when its turns here began and ended: the copy\'s moves, then the ones seen here', () => {
    const T = (m: number) => `2026-12-20T13:${String(m).padStart(2, '0')}:00.000Z`
    const move = (m: number, process_status: string) => ({ timestamp: T(m), process_status, reason: 'x', changed_by: 'session-runner' })
    const read = (moves: unknown[], over: Record<string, unknown>, live: Record<string, unknown>) => {
      const r = withLiveSession(row({ status_history: undefined, ...over } as Partial<SessionRecord>), liveSessionOf({ lastActiveAt: T(50), moves, ...live }), () => Date.parse(T(59)))
      expect(r.last_status_change).toBe(r.status_history?.[0]?.timestamp)
      return (r.status_history ?? []).map((h) => `${h.timestamp.slice(14, 16)} ${h.process_status} ${h.reason}`)
    }
    const idle = { state: 'idle', lastTurn: 'completed' }
    // A turn the primary saw begin: this host saw it begin a moment later, which is no second start.
    expect(read([{ at: T(5), state: 'idle', end: 'completed' }, { at: T(2), state: 'working' }], { status_history: [move(1, 'running')] }, idle)).toEqual(['05 idle turn_completed', '01 running x'])
    // One sent here since: its start and its end, over what the copy knew.
    expect(read([{ at: T(9), state: 'idle', end: 'completed' }, { at: T(7), state: 'working' }, { at: T(3), state: 'idle' }], { process_status: 'idle', status_history: [move(4, 'idle'), move(1, 'running')] }, idle))
      .toEqual(['09 idle turn_completed', '07 running message_sent', '04 idle x', '01 running x'])
    // A session started here has no history of its own.
    expect(read([{ at: T(3), state: 'idle', end: 'interrupted' }, { at: T(2), state: 'working' }], {}, { ...idle, lastTurn: 'interrupted' })).toEqual(['03 idle turn_interrupted', '02 running message_sent'])
    expect(read([{ at: T(2), state: 'working' }], {}, { state: 'working' })).toEqual(['02 running message_sent'])
    expect(read([{ at: T(6), state: 'stopped' }, { at: T(2), state: 'working' }], {}, { state: 'stopped', stop: stop({ by: 'task:lead' }) })).toEqual(['06 stopped expected_teardown', '02 running message_sent'])
    // Not seen by a process manager restarted since: a turn's end is the last write, its start is not known.
    expect(read([], { status_history: [move(1, 'running')] }, idle)).toEqual(['50 idle turn_completed', '01 running x'])
    expect(read([], { process_status: 'idle', status_history: [move(1, 'idle')] }, { state: 'working' })).toEqual(['01 idle x'])
  })

  it('a session this host judges, and one nothing is known of, are left as they are', () => {
    const own = row({ judge: 'host' } as Partial<SessionRecord>), other = row()
    expect(withLiveSession(own, liveSessionOf({ state: 'stopped' }))).toBe(own)
    // The start of a turn its runner was not there for is the one thing added: never a second start, never a state.
    const T = (m: number) => `2026-12-20T13:0${m}:00.000Z`
    const moves = [{ at: T(6), state: 'idle', end: 'completed' }, { at: T(5), state: 'working' }, { at: T(2), state: 'working' }]
    const h = (m: number, process_status: string) => ({ timestamp: T(m), process_status, reason: 'x', changed_by: 'session-runner' })
    const judged = (...status_history: unknown[]) => withLiveSession({ ...own, process_status: 'idle', status_history } as SessionRecord, liveSessionOf({ state: 'idle', moves })) as SessionRecord
    expect(judged(h(7, 'idle'), h(3, 'stopped'), h(1, 'running')).status_history!.map((m) => `${m.timestamp[15]} ${m.process_status}`)).toEqual(['7 idle', '5 running', '3 stopped', '1 running'])
    expect(judged(h(7, 'idle'), h(4, 'running')).status_history).toHaveLength(2)
    expect(withLiveSession(other, undefined)).toBe(other)
  })

  it('an error the primary recorded stays until the session does something again', () => {
    const T = (m: number) => `2026-12-20T13:${String(m).padStart(2, '0')}:00.000Z`
    const failed = (over: Partial<SessionRecord> = {}) => row({
      process_status: 'error', status_reason: 'api_error', errorMessage: 'The provider refused the rake', errorKind: 'terminal', last_status_change: T(10), activity: undefined, pendingPermission: undefined, ...over,
    } as Partial<SessionRecord>)
    const ended = { state: 'stopped', lastActiveAt: T(10) }
    // Its process is gone, as the error says: seen here to end a moment later, or not seen by a process manager restarted since.
    for (const live of [{ ...ended, moves: [{ at: T(11), state: 'stopped' }, { at: T(9), state: 'working' }] }, ended, { state: 'stopped' }]) {
      const was = failed()
      expect(withLiveSession(was, liveSessionOf(live))).toBe(was)
    }
    // An engine's worker lives on after a turn that failed: at rest since, the error is its last word.
    const codex = failed({ engine: 'codex' } as Partial<SessionRecord>)
    expect(withLiveSession(codex, liveSessionOf({ state: 'idle', worker: true, lastTurn: 'failed', moves: [{ at: T(10), state: 'idle', end: 'failed' }, { at: T(9), state: 'working' }] }))).toBe(codex)
    // So it is for one this process manager took over when it started again: no turn of it ended here, so how is not known.
    for (const moves of [[], [{ at: T(10), state: 'idle' }]]) expect(withLiveSession(codex, liveSessionOf({ state: 'idle', worker: true, lastActiveAt: T(10), moves }))).toBe(codex)
    expect(withLiveSession(codex, liveSessionOf({ state: 'idle', worker: true, lastActiveAt: T(40) })).process_status).toBe('idle')
    // It went on since: by a turn seen here, or by what it wrote long after.
    for (const live of [
      { ...ended, moves: [{ at: T(30), state: 'stopped' }, { at: T(20), state: 'working' }] }, { ...ended, moves: [{ at: T(20), state: 'idle', end: 'completed' }] }, { state: 'stopped', lastActiveAt: T(40) },
      { state: 'working' }, { state: 'idle', lastTurn: 'completed' },
    ]) {
      const now = withLiveSession(failed(), liveSessionOf(live))
      expect(now.process_status, JSON.stringify(live)).not.toBe('error')
      expect([now.errorMessage, now.errorKind]).toEqual([undefined, undefined])
    }
    // A link the primary lost is no failure of the session's: its process runs here.
    expect(withLiveSession(failed({ status_reason: 'remote_unreachable' } as Partial<SessionRecord>), liveSessionOf({ state: 'idle', lastTurn: 'failed' })).process_status).toBe('idle')
    // Stopped here since: a stop ends an errored session too, as the primary's own does (session-stop.ts).
    expect(withLiveSession(failed(), liveSessionOf({ ...ended, stop: stop() }))).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', personStop: { by: 'person' } })
  })

  it('no state told is no state: the row stays as the copy has it, whatever its engine', () => {
    for (const r of [row(), row({ engine: 'codex' } as Partial<SessionRecord>)]) expect(withLiveSession(r, liveSessionOf({ sid: SID, worker: true }))).toBe(r)
    // An older process manager looks for every session among Claude Code's processes: what it says of another engine's is not known.
    const codex = row({ engine: 'codex' } as Partial<SessionRecord>)
    expect(withLiveSession(codex, liveSessionOf({ state: 'stopped' }))).toBe(codex)
    expect(withLiveSession(codex, liveSessionOf({ state: 'idle', lastTurn: 'completed', worker: true }))).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed' })
  })
})
