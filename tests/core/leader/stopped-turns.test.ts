/** A turn a person stopped from the phone while the primary is away: what the companion's older copies read then (core/leader/stopped-turns.ts). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('stopped-turns'))
let epoch: number | null = 3
vi.mock('../../../src/core/leader/backup-leader.js', () => ({ getBackupLeader: async () => ({ leadFor: () => (epoch === null ? null : { walnutId: 'w', epoch }) }) }))
import { _resetStoppedTurnsForTesting, noteTurnGoesOn, noteTurnStopped, noteWordsSent, sessionsWithStoppedTurns, statusWithStoppedTurn, stoppedTurns, STOPPED_TURN_WAITS } from '../../../src/core/leader/stopped-turns.js'
import type { SessionRecord } from '../../../src/core/types.js'
import type { UserStatus } from '../../../src/core/user-status.js'

const S = '11111111-2222-4333-8444-555555555555'
const stopped = async () => [...await stoppedTurns()]
const turn = { id: 'turn', kind: 'turn' as const, state: 'working' as const, what: 'Its turn is running' }
const watch = { id: 'watch:Seeds', kind: 'watch' as const, state: 'waiting' as const, what: 'Seeds' }

beforeEach(() => { epoch = 3; _resetStoppedTurnsForTesting() })

describe('how long a stopped turn is known', () => {
  it('until the session may run again: words sent to it by any command that carries them, a turn it starts, a call it makes', async () => {
    for (const again of [
      () => noteWordsSent('send', { sid: S }), () => noteWordsSent('bridgeResume', { sid: S }),
      () => noteWordsSent('leader.deliver', { delivery: { toSid: S } }), () => noteWordsSent('leader.deliver', { delivery: { to: S } }), () => noteTurnGoesOn(S),
    ]) {
      noteTurnStopped(S, 'devbox', 3)
      noteWordsSent('status', { sid: S }); noteWordsSent('send', { sid: 'another' })
      expect(await stopped()).toEqual([S])
      again()
      expect(await stopped()).toEqual([])
    }
  })

  it('until the primary is back, and not again when the companion leads anew', async () => {
    noteTurnStopped(S, 'devbox', 3)
    epoch = null
    expect(await stopped()).toEqual([])
    noteTurnStopped(S, 'devbox', 3)
    epoch = 5
    expect(await stopped()).toEqual([])
    epoch = 3
    expect(await stopped()).toEqual([])
  })
})

describe('what the copies read with it', () => {
  const ids = new Set([S])
  it('the session is idle, any other as it was', () => {
    const rows = [{ claudeSessionId: S, process_status: 'running' }, { claudeSessionId: 'b', process_status: 'running' }, { claudeSessionId: 'c', process_status: 'stopped' }] as SessionRecord[]
    expect(sessionsWithStoppedTurns(rows, ids).map((r) => r.process_status)).toEqual(['idle', 'running', 'stopped'])
    expect(rows[0]!.process_status).toBe('running')
  })

  it('a task that worked by that turn alone waits on the next message', () => {
    const s = statusWithStoppedTurn({ state: 'working', now: 'Pruning', next: 'The hedge', lines: [turn, watch] }, S, ids)
    expect(s).toMatchObject({ state: 'waiting', kind: 'you', waitingOn: STOPPED_TURN_WAITS, next: 'The hedge' })
    expect(s.now).toBeUndefined()
    expect(s.lines!.map((l) => l.id)).toEqual(['watch:Seeds', 'wait:stopped'])
  })

  it('what it asks and its own work that goes on stand, without the line of the turn', () => {
    const asks: UserStatus = { state: 'needs', ask: 'Which hedge?', working: true, lines: [turn] }
    expect(statusWithStoppedTurn(asks, S, ids)).toEqual({ state: 'needs', ask: 'Which hedge?', lines: [] })
    const own: UserStatus = { state: 'working', lines: [turn, { id: 'own:Build', kind: 'own', state: 'working', what: 'Build' }] }
    expect(statusWithStoppedTurn(own, S, ids)).toMatchObject({ state: 'working', lines: [{ id: 'own:Build' }] })
  })

  it('any other task, and a finished one, is the very same', () => {
    const s: UserStatus = { state: 'working', lines: [turn] }
    expect(statusWithStoppedTurn(s, 'b', ids)).toBe(s)
    expect(statusWithStoppedTurn(s, undefined, ids)).toBe(s)
    const done: UserStatus = { state: 'done' }
    expect(statusWithStoppedTurn(done, S, ids)).toBe(done)
  })
})
