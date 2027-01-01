/**
 * The status line of a task whose phase was set on the companion while the primary is away
 * (src/core/leader/status-here.ts): the newer fact stands over the copy's line of the phase before.
 */
import { describe, expect, it } from 'vitest'
import { statusShownHere, type StatusFactsHere, type StatusTask } from '../../../src/core/leader/status-here.js'
import { deriveUserStatus, NOT_STARTED_YET, type UserStatus } from '../../../src/core/user-status.js'

const NOT_STARTED: UserStatus = { state: 'waiting', kind: 'not-started', waitingOn: NOT_STARTED_YET }
const task = (over: Partial<StatusTask>): StatusTask => ({ id: 't1', phase: 'NEED_ACTION', status: 'in_progress', ...over })
const facts = (over: Partial<StatusFactsHere> = {}): StatusFactsHere => ({ phaseSetHere: () => true, startedHere: () => undefined, derive: deriveUserStatus, ...over })

describe('the status shown of a task the companion knows newer than its copy', () => {
  it('a task marked as needing the person no longer reads as not started', () => {
    const shown = statusShownHere(task({ user_status: NOT_STARTED }), facts())
    expect(shown?.state).toBe('needs')
    expect(shown?.ask).toMatch(/need you/)
  })

  it('a task made and run here has a status line of its own', () => {
    const idle = facts({ phaseSetHere: () => false, startedHere: () => ({ process_status: 'idle' }) })
    const running = facts({ phaseSetHere: () => false, startedHere: () => ({ process_status: 'running' }) })
    expect(statusShownHere(task({}), idle)).toMatchObject({ state: 'read' })
    expect(statusShownHere(task({ phase: 'IN_PROGRESS' }), running)).toMatchObject({ state: 'working' })
    // Started from the primary's own TODO: the copy's line is of the time before the start.
    expect(statusShownHere(task({ phase: 'IN_PROGRESS', user_status: NOT_STARTED }), running)).toMatchObject({ state: 'working' })
  })

  it('a task handed back at its turn\'s end no longer reads as working', () => {
    expect(statusShownHere(task({ session_id: 's1', user_status: { state: 'working', now: 'Pruning' } }), facts())).toMatchObject({ state: 'read' })
  })

  it('an open question, a wait with its own words and a finished task keep what the copy says', () => {
    const asks: UserStatus = { state: 'needs', ask: 'Which hedge?' }
    const waits: UserStatus = { state: 'waiting', kind: 'trigger', waitingOn: 'The frost watch' }
    expect(statusShownHere(task({ user_status: asks }), facts())).toBe(asks)
    expect(statusShownHere(task({ phase: 'WAITING', user_status: waits }), facts())).toBe(waits)
    expect(statusShownHere(task({ phase: 'COMPLETE', status: 'done', user_status: NOT_STARTED }), facts())).toBe(NOT_STARTED)
  })

  it('a task nothing was written of here keeps its copy, and its threads stay beside a derived line', () => {
    expect(statusShownHere(task({ user_status: NOT_STARTED }), facts({ phaseSetHere: () => false }))).toBe(NOT_STARTED)
    const threads = { shown: 2, needs: 0 } as UserStatus['threads']
    expect(statusShownHere(task({ user_status: { ...NOT_STARTED, threads } }), facts())?.threads).toBe(threads)
  })
})
