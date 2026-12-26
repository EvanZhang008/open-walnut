/**
 * By conversation, the number over the list is what he finds in it (web/src/components/org/time-needs.ts; 2026-12-26: "11 need
 * you" over fifteen red dots). The dot, the split of the list and the number ask one function.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sweepWords } from '../../src/core/org/thread-sweep'
import { countDrawn, needsHimIn, timeNeeds } from '../../web/src/components/org/time-needs'
import { NO_SWEEP, nextSweepCard } from '../../web/src/components/org/thread-sweep-page-model'
import type { Conversation } from '../../web/src/components/org/thread-time-model'

const NONE = new Set<string>()
const talk = (id: string, thread: string, more: Partial<Conversation> = {}): Conversation => ({ id, t: { id: thread } as never, b: { key: id } as never, at: '', said: '', read: false, his: false, ...more })
const LIST = [talk('a1', 'van'), talk('a2', 'van'), talk('b1', 'roses', { read: true }), talk('c1', 'shed', { his: true }), talk('d1', 'below', { b: null }), talk('e1', 'pond')]
const threads = { ...NO_SWEEP, count: { ...NO_SWEEP.count, needs: ['pond', 'van'] }, order: ['pond', 'van', 'roses'] }

describe('the number over By conversation', () => {
  it('counts each conversation that has something for him, two of one thread as two', () => {
    const now = countDrawn(threads, timeNeeds(LIST, NONE))
    expect(now.count.needs).toEqual(['van', 'van', 'below', 'pond'])
    expect(sweepWords(now.count.needs.length).key).toBe('4 need you')
  })
  it('leaves out one he greyed here, and says All seen when none is left', () => {
    expect(timeNeeds(LIST, new Set(['a1'])).needs).toEqual(['van', 'below', 'pond'])
    expect(sweepWords(timeNeeds(LIST, new Set(LIST.map((c) => c.id))).needs.length)).toEqual({ key: null, said: 'All seen' })
  })
  it('its key goes down the list as drawn', () => {
    const now = countDrawn(threads, timeNeeds(LIST, NONE))
    expect([null, 'van', 'below', 'pond'].map((from) => nextSweepCard(now, from))).toEqual(['van', 'below', 'pond', 'van'])
  })
  it('is the threads\' own where the list draws threads', () => {
    expect(countDrawn(threads, null)).toBe(threads)
  })
  it('is asked by the dot and by the split of the list', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/org/ThreadTimeList.tsx'), 'utf8')
    expect(src.match(/needsHimIn\(/g)).toHaveLength(2)
    expect(src).not.toMatch(/!c\.read && !c\.his/)
    expect(needsHimIn(LIST[0]!, true)).toBe(false)
  })
})
