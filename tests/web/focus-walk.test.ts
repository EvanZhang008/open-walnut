/**
 * The one walk of a Tab trap (web/src/utils/focus-walk.ts): it focuses the stop asked for and, when
 * that stop does not take the focus, goes on to the next one, round the ends, at most once round.
 * Fake elements: one that takes the focus sets the document's active element, one that cannot
 * (hidden by `visibility`, in a closed fold) leaves it, as the browser does.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { focusStopFrom } from '../../web/src/utils/focus-walk'

interface Fake { name: string; focus: (options?: FocusOptions) => void }
const g = globalThis as { document?: unknown }
const saved = g.document
const doc: { activeElement: Fake | null } = { activeElement: null }
const stop = (name: string): Fake => { const e: Fake = { name, focus: () => { doc.activeElement = e } }; return e }
const dead = (name: string): Fake => ({ name, focus: () => {} })
const walk = (stops: Fake[], from: number, back: boolean) =>
  (focusStopFrom(stops as unknown as HTMLElement[], from, back) as unknown as Fake | null)?.name ?? null

describe('focusStopFrom', () => {
  afterEach(() => { g.document = saved; doc.activeElement = null })

  it('focuses the stop asked for, and wraps a place past either end', () => {
    g.document = doc
    const stops = [stop('a'), stop('b'), stop('c')]
    expect(walk(stops, 1, false)).toBe('b')
    expect(walk(stops, 3, false)).toBe('a')
    expect(walk(stops, -1, true)).toBe('c')
    expect(walk(stops, -4, true)).toBe('c')
    expect(doc.activeElement?.name).toBe('c')
  })

  it('passes over stops that cannot take the focus, forward and back, round the ends', () => {
    g.document = doc
    const stops = [stop('a'), dead('x'), dead('y'), stop('b'), dead('z')]
    expect(walk(stops, 1, false)).toBe('b')
    expect(walk(stops, 4, false)).toBe('a')
    expect(walk(stops, 2, true)).toBe('a')
    expect(walk(stops, 4, true)).toBe('b')
  })

  it('returns null and leaves the focus where it was when no stop takes it, or there is none', () => {
    g.document = doc
    const trigger = stop('trigger')
    doc.activeElement = trigger
    expect(walk([dead('x'), dead('y')], 0, false)).toBeNull()
    expect(walk([dead('x'), dead('y')], 1, true)).toBeNull()
    expect(walk([], 0, false)).toBeNull()
    expect(doc.activeElement).toBe(trigger)
  })

  it('stays on the stop that holds the focus when it is the only one that can', () => {
    g.document = doc
    const only = stop('only')
    const stops = [dead('x'), only, dead('y')]
    only.focus()
    expect(walk(stops, 2, false)).toBe('only')
    expect(walk(stops, 0, true)).toBe('only')
  })

  it('takes a stop whose own focus handler hands the focus on, and answers who holds it', () => {
    g.document = doc
    const field = stop('field')
    const proxy: Fake = { name: 'proxy', focus: () => { doc.activeElement = field } }
    expect(walk([stop('a'), proxy, stop('never')], 1, false)).toBe('field')
  })

  it('tries each stop once', () => {
    g.document = doc
    let calls = 0
    const counted = (): Fake => ({ name: 'x', focus: () => { calls += 1 } })
    expect(walk([counted(), counted(), counted()], 1, false)).toBeNull()
    expect(calls).toBe(3)
  })

  it('hands its options to focus()', () => {
    g.document = doc
    let got: FocusOptions | undefined
    const e: Fake = { name: 'a', focus: (options) => { got = options; doc.activeElement = e } }
    focusStopFrom([e] as unknown as HTMLElement[], 0, false, { preventScroll: true })
    expect(got).toEqual({ preventScroll: true })
  })

  it('with no document, focuses the stop asked for and answers it', () => {
    g.document = undefined
    let focused = ''
    const stops: Fake[] = [{ name: 'a', focus: () => { focused = 'a' } }, { name: 'b', focus: () => { focused = 'b' } }]
    expect(walk(stops, 1, false)).toBe('b')
    expect(focused).toBe('b')
  })
})
