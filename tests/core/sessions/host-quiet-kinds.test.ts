/**
 * Every kind of quiet turn a host runs for its own session (src/core/sessions/quiet-turn.ts
 * QUIET_TURN_KINDS: held notes, its idle compaction, a context compaction) reaches the leader stamped
 * with that kind (stampHostQuietFact), and the leader follows it as quiet (noteHostQuietFact): its
 * result's generation reads quiet, its window keeps the status reconcile from asking a status
 * question for it, and its end tells the leader's listeners the host ran it, so the leader's own
 * idle compaction leaves it to the host. 2026-12-12: only held notes were stamped, so a host's idle
 * compaction read on the leader as a work turn. A new kind is covered here by being in the list.
 *
 * One module plays both sides: the host's quiet turn is begun and stamped, then forgotten (the
 * leader has none of its own), then the stamped facts are applied as the leader applies them.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  QUIET_TURN_KINDS, addQuietTurnEndListener, beginQuietTurn, isQuietTurn, lastQuietWindow, noteHostQuietFact,
  noteQuietTurnDelivery, noteTurnStart, quietTurnKind, resetQuietTurnsForTest, stampHostQuietFact, type QuietTurnEnd,
} from '../../../src/core/sessions/quiet-turn.js'
import { statusMissed } from '../../../src/core/sessions/status-reconcile.js'
import { STATUS_RULE_VERSION } from '../../../src/core/user-status.js'

const SID = '70000000-0000-4000-8000-0000000000a1'
const hostJudged = () => true

beforeEach(() => resetQuietTurnsForTest())
afterEach(() => resetQuietTurnsForTest())

describe.each(QUIET_TURN_KINDS.map((k) => [k]))('a host\'s own %s quiet turn', (kind) => {
  it('goes to the leader stamped with its kind, and the leader reads it quiet', () => {
    // The host: its quiet turn's row goes out alone, the CLI's turn start names generation 5.
    const row = `qm-quiet-${kind}-row`
    beginQuietTurn(SID, kind, kind, Date.now(), row)
    noteQuietTurnDelivery(SID, [row])
    noteTurnStart(SID, 5)
    const facts: Array<[string, unknown]> = [
      ['session:messages-delivered', { sessionId: SID, count: 1, messageIds: [row], turnGen: 4 }],
      ['session:tool-use', { sessionId: SID, toolName: 'Bash' }],
      ['session:result', { sessionId: SID, turnGen: 5, isError: false }],
    ]
    const stamped = facts.map(([name, data]) => [name, stampHostQuietFact(name, data)] as const)
    for (const [, d] of stamped) expect(d).toMatchObject({ quiet: kind })

    // The leader: no quiet turn of its own (it never sent that row).
    resetQuietTurnsForTest()
    const ends: QuietTurnEnd[] = []
    const off = addQuietTurnEndListener((e) => ends.push(e))
    for (const [name, d] of stamped) noteHostQuietFact(name, d, hostJudged)
    expect(quietTurnKind(SID)).toBe(kind)
    expect(isQuietTurn(SID, 5)).toBe(true)
    const window = lastQuietWindow(SID)
    expect(window?.endedAt).toBeDefined()

    // The status reconcile asks no status question for the session's status change at its end.
    const ended = window!.endedAt!
    const task = { phase: 'NEED_ACTION', status: 'in_progress', status_report: { at: new Date(ended - 60 * 60_000).toISOString(), state: 'needs', rule: STATUS_RULE_VERSION } } as never
    const rec = { claudeSessionId: SID, process_status: 'idle', last_status_change: new Date(ended).toISOString(), provider: 'cli' } as never
    expect(statusMissed(task, rec, ended + 20 * 60_000)).toBeNull()

    // A real turn's fact after it (no stamp) ends it; the end says the host ran it.
    noteHostQuietFact('session:user-line', { sessionId: SID, uuid: 'u-1' }, hostJudged)
    expect(quietTurnKind(SID)).toBeUndefined()
    expect(ends).toEqual([expect.objectContaining({ kind, onHost: true })])
    off()
  })
})

describe('on the host, before a quiet turn\'s row went out', () => {
  it.each(QUIET_TURN_KINDS.map((k) => [k]))('no other fact is stamped %s (a late end of the turn before is a real one)', (kind) => {
    beginQuietTurn(SID, kind, kind, Date.now(), `qm-quiet-${kind}-waits`)
    expect(stampHostQuietFact('session:result', { sessionId: SID, turnGen: 3, isError: false })).not.toHaveProperty('quiet')
    expect(stampHostQuietFact('session:error', { sessionId: SID, error: 'x' })).not.toHaveProperty('quiet')
    expect(stampHostQuietFact('session:turn-settled', { sessionId: SID, turnGen: 3 })).not.toHaveProperty('quiet')
  })

  it('a context compaction with no row of its own: its facts are stamped while it runs', () => {
    beginQuietTurn(SID, 'context-compact', 'context-compact', Date.now())
    expect(stampHostQuietFact('session:tool-use', { sessionId: SID, toolName: 'Bash' })).toMatchObject({ quiet: 'context-compact' })
  })
})

describe('a quiet turn the host runs of another kind than the one the leader follows', () => {
  it('replaces it: the leader follows the host\'s newer kind', () => {
    noteHostQuietFact('session:messages-delivered', { sessionId: SID, messageIds: ['qm-quiet-a'], quiet: 'held-notes' }, hostJudged)
    expect(quietTurnKind(SID)).toBe('held-notes')
    noteHostQuietFact('session:messages-delivered', { sessionId: SID, messageIds: ['qm-quiet-b'], quiet: 'idle-compact' }, hostJudged)
    expect(quietTurnKind(SID)).toBe('idle-compact')
  })

  it('a stamp that names no kind is no stamp: that fact is a real turn', () => {
    noteHostQuietFact('session:messages-delivered', { sessionId: SID, messageIds: ['qm-quiet-a'], quiet: 'held-notes' }, hostJudged)
    noteHostQuietFact('session:result', { sessionId: SID, turnGen: 9, quiet: 'something-else' }, hostJudged)
    expect(quietTurnKind(SID)).toBeUndefined()
    expect(isQuietTurn(SID, 9)).toBe(false)
  })
})
