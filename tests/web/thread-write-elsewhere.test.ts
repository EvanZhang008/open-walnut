/**
 * His read of a card of a task below the server answered with another thread
 * (web/src/components/org/thread-write-failure.ts wroteElsewhere): nothing of this card was read, so
 * the list says it as not saved, in its own words, never draws it read. 2026-12-19 walk: a box's
 * Acknowledge on a lead's card of a task below answered 200 with the lead's thread a merge had gone
 * into; the card came back unread with nothing said. Only a card that named its owner: the node's own
 * card of a merged id is answered with the thread it went into, and that is its read. Made-up ids.
 */
import { describe, expect, it } from 'vitest'
import { ELSEWHERE_WORDS, NOT_SAVED_WORDS, failureOfPatch, failureWords, wroteElsewhere } from '../../web/src/components/org/thread-write-failure'
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack'

const READ = ackAnswersPatch([{ id: 'tm-aa01', at: '2026-01-01T00:00:00.000Z' }])

describe('a read answered with another thread', () => {
  it.each([
    ['a box read', READ],
    ['the card\'s own Acknowledge', { close: 'acked' as const }],
  ])('%s answered with another thread is no read of this card', (_n, patch) => {
    expect(wroteElsewhere('th-x1', patch, { id: 'th-y1' }, 'task-trays')).toBe(true)
    expect(wroteElsewhere('th-x1', patch, { id: 'th-x1' }, 'task-trays')).toBe(false)
    expect(wroteElsewhere('th-x1', patch, undefined, 'task-trays')).toBe(false)
  })
  it.each([
    ['a box read', READ],
    ['the card\'s own Acknowledge', { close: 'acked' as const }],
  ])('%s of the node\'s own card (no owner) answered with the thread its id went into is its read', (_n, patch) => {
    expect(wroteElsewhere('th-x1', patch, { id: 'th-y1' }, undefined)).toBe(false)
  })
  it('a write that is no read of his (a merge, a title, a snooze) may answer with another thread', () => {
    expect(wroteElsewhere('th-x1', { merge_into: 'th-y1' }, { id: 'th-y1' }, 'task-trays')).toBe(false)
    expect(wroteElsewhere('th-x1', { snooze: '2026-01-02T00:00:00.000Z' }, { id: 'th-y1' }, 'task-trays')).toBe(false)
  })
  it('is said on the card as an Acknowledge that did not go, in its own words', () => {
    const err = new Error(ELSEWHERE_WORDS)
    expect(failureWords(err)).toBe(ELSEWHERE_WORDS)
    expect(failureOfPatch(READ, failureWords(err), 'tm-aa01')).toEqual({ how: 'ack', why: ELSEWHERE_WORDS, box: 'tm-aa01' })
    expect(ELSEWHERE_WORDS).not.toBe(NOT_SAVED_WORDS)
  })
})
