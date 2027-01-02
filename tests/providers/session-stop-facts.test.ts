/** The stop that stands over a session, read from what a host keeps for its primary (session-stop-facts.ts). */
import { describe, expect, it } from 'vitest'
import { sessionStopsOf } from '../../src/providers/session-stop-facts.js'

const SID = 'sid-bed', AT = '2026-12-20T12:00:00.000Z'
const stop = (id: string, by?: string, more = {}) => ({ kind: 'stop', sid: SID, stopRequestId: id, requestedAt: AT, ...(by ? { by } : {}), ...more })
const interrupt = { kind: 'session-act', act: 'interrupt', sid: SID, actId: 'act-1', requestedAt: AT }
const words = (person?: true) => ({ kind: 'delivery', fromSessionId: '', toSessionId: SID, messageId: 'qm-1', ...(person ? { person } : {}) })
const resumed = { kind: 'resume', sid: SID }
const of = (...records: object[]) => sessionStopsOf(records).get(SID)

describe('the stop that stands over a session', () => {
  it('is the last one asked, with who asked', () => {
    expect(of()).toBeUndefined()
    expect(of(stop('s-1', 'human'))).toEqual({ id: 's-1', at: AT, by: 'human', how: 'session' })
    expect(of(interrupt, stop('s-1', 'task:lead'))).toEqual({ id: 's-1', at: AT, by: 'task:lead', how: 'session' })
    expect(of(interrupt)).toEqual({ id: 'act-1', at: AT, by: 'human', how: 'turn' })
    // An older companion names nobody.
    expect(of(stop('s-1'))).toEqual({ id: 's-1', at: AT, how: 'session' })
  })

  it('one that found nothing running leaves the stop that ended it', () => {
    expect(of(stop('s-1', 'human'), stop('s-2', 'agent', { idle: true }))?.id).toBe('s-1')
    expect(of(stop('s-2', 'agent', { idle: true }))?.id).toBe('s-2')
  })

  it('a person\'s waits for the person\'s words, and nobody else\'s; an agent\'s is over once it was started again', () => {
    for (const theirs of [stop('s-1', 'human'), stop('s-1'), interrupt]) {
      expect(of(theirs, words(), resumed)).toBeDefined()
      expect(of(theirs, words(true))).toBeUndefined()
    }
    expect(of(interrupt, { kind: 'session-act', act: 'spoke', sid: SID, actId: 'act-1', requestedAt: AT })).toBeUndefined()
    expect(of(stop('s-1', 'agent'), words())).toBeDefined()
    expect(of(stop('s-1', 'agent'), words(), resumed)).toBeUndefined()
  })
})
