/**
 * By conversation, the number over the list is what he finds in it (web/src/components/org/time-needs.ts; 2026-12-26: "11 need
 * you" over fifteen red dots). The dot, the split of the list and the number ask one function.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sweepWords } from '../../src/core/org/thread-sweep'
import { countDrawn, goesOnFrom, needsHimIn, timeNeeds } from '../../web/src/components/org/time-needs'
import { NO_SWEEP, countKeyName, nextSweepCard } from '../../web/src/components/org/thread-sweep-page-model'
import type { Conversation } from '../../web/src/components/org/thread-time-model'

const NONE = new Set<string>()
const talk = (id: string, thread: string, more: Partial<Conversation> = {}): Conversation => ({ id, t: { id: thread } as never, b: { key: id } as never, at: '', said: '', read: false, his: false, ...more })
const LIST = [talk('a1', 'van'), talk('a2', 'van'), talk('b1', 'roses', { read: true }), talk('c1', 'shed', { his: true }), talk('d1', 'below', { b: null }), talk('e1', 'pond')]
const threads = { ...NO_SWEEP, count: { ...NO_SWEEP.count, needs: ['pond', 'van'] }, order: ['pond', 'van', 'roses'] }

describe('the number over By conversation', () => {
  it('counts each conversation that has something for him, two of one thread as two', () => {
    const now = countDrawn(threads, timeNeeds(LIST, NONE))
    expect(now.count.needs).toEqual(['a1', 'a2', 'below', 'e1'])
    expect(sweepWords(now.count.needs.length).key).toBe('4 need you')
  })
  it('leaves out one he greyed here, and says All seen when none is left', () => {
    expect(timeNeeds(LIST, new Set(['a1'])).needs).toEqual(['a2', 'below', 'e1'])
    expect(sweepWords(timeNeeds(LIST, new Set(LIST.map((c) => c.id))).needs.length)).toEqual({ key: null, said: 'All seen' })
  })
  it('its key steps through what it counts, down the page: two of one thread are two steps, a thread of a task below its card', () => {
    const now = countDrawn(threads, timeNeeds(LIST, NONE)), steps: string[] = []
    for (let at: string | null = null; steps.length < now.count.needs.length + 1;) steps.push((at = nextSweepCard(now, at))!)
    expect(steps).toEqual([...now.count.needs, 'a1'])
    const moved = timeNeeds([LIST[5]!, ...LIST.slice(0, 5)], NONE)
    expect(nextSweepCard(countDrawn(threads, moved), null), 'the order is the page\'s').toBe('e1')
  })
  it('goes on from where he was when the page counts by the other way since', () => {
    const talks = countDrawn(threads, timeNeeds(LIST, NONE))
    expect(goesOnFrom(talks, { id: 'a2', thread: 'van' })).toBe('a2')
    expect(goesOnFrom(threads, { id: 'a2', thread: 'van' }), 'List: its thread').toBe('van')
    expect(goesOnFrom(talks, { id: 'pond', thread: 'pond' }), 'By conversation: the first of the thread').toBe('e1')
    expect(goesOnFrom(talks, null)).toBeNull()
  })
  it('says what it counts in its name', () => {
    expect([countKeyName('354 need you', 354), countKeyName('1 needs you', 1)]).toEqual(['354 conversations need you: go to the next one', '1 conversation needs you: go to the next one'])
    expect(countKeyName('16 need you')).toBe('16 need you: go to the next card')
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
