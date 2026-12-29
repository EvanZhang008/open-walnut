/**
 * What a press on a greyed list does first (web/src/components/org/ack-stay-store.tsx staysModel): its card draws
 * at once, and the write and the list come once the frame that shows it is painted. A page that draws no frame (a
 * hidden tab) waits for none. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_STAYS, type AckStays, type Stay } from '../../web/src/components/org/ack-stay'
import { sameStay, staysModel } from '../../web/src/components/org/ack-stay-store'

const NODE = 'node-garden'
const at = (deadline: number): AckStays => ({ ...NO_STAYS, deadline })
const frames: Array<() => void> = []
const g = globalThis as unknown as Record<string, unknown>
let seen: string[] = []

function model() {
  const m = staysModel({ key: NODE, m: NO_STAYS })
  m.cards.subscribe(() => seen.push(`cards ${m.cards.get().deadline}`))
  m.held.subscribe(() => seen.push(`list ${m.held.get().m.deadline}`))
  return m
}
const paint = () => { for (const f of frames.splice(0)) f(); vi.advanceTimersByTime(0) }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  seen = []; frames.length = 0
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.document = { visibilityState: 'visible' }
})
afterEach(() => { vi.useRealTimers(); delete g.requestAnimationFrame; delete g.document })

describe('his press', () => {
  it('tells its card at once; the write, then the list, once the frame is painted', async () => {
    const m = model()
    m.press((h) => ({ ...h, m: at(1) }))
    const wrote = m.afterPress(async () => { seen.push('write'); return true })
    expect(m.latest.current.deadline, 'a handler reads it at once').toBe(1)
    expect(seen).toEqual(['cards 1'])
    paint()
    expect(seen).toEqual(['cards 1', 'write', 'list 1'])
    expect(await wrote).toBe(true)
  })

  it('two presses before a frame: both cards at once, both writes in their order, the list once', () => {
    const m = model()
    for (const n of [1, 2]) { m.press((h) => ({ ...h, m: at(n) })); void m.afterPress(async () => { seen.push(`write ${n}`) }) }
    paint()
    expect(seen).toEqual(['cards 1', 'cards 2', 'write 1', 'write 2', 'list 2'])
  })

  it('a frame that never comes holds the write 250 ms at most', () => {
    const m = model()
    m.press((h) => ({ ...h, m: at(1) }))
    void m.afterPress(async () => { seen.push('write') })
    vi.advanceTimersByTime(250)
    expect(seen).toEqual(['cards 1', 'write', 'list 1'])
  })

  it('in a hidden tab nothing waits', () => {
    g.document = { visibilityState: 'hidden' }
    const m = model()
    m.press((h) => ({ ...h, m: at(1) }))
    void m.afterPress(async () => { seen.push('write') })
    expect(seen).toEqual(['cards 1', 'list 1', 'write', 'list 1'])
  })
})

describe('what his Hide all reads', () => {
  it('is the set as last drawn: a press made in the same turn is not on it, the next turn it is', async () => {
    const m = model()
    m.press((h) => ({ ...h, m: at(1) }))
    expect(m.drawn.current.deadline).toBe(null)
    await Promise.resolve()
    expect(m.drawn.current.deadline, 'drawn on its card, before the list hears of it').toBe(1)
    expect(seen).toEqual(['cards 1'])
  })
})

describe('any other change', () => {
  it('is drawn by the cards and the list together', () => {
    const m = model()
    m.set((h) => ({ ...h, m: at(3) }))
    expect(seen).toEqual(['cards 3', 'list 3'])
    m.set((h) => h)
    expect(seen, 'the same set tells nobody').toHaveLength(2)
  })

  it('a settle of a set he pressed on since is dropped', () => {
    const m = model()
    const drawn = m.held.get()
    m.press((h) => ({ ...h, m: at(4) }))
    m.settled(drawn, { key: NODE, m: at(9) }, true)
    expect(m.latest.current.deadline).toBe(4)
  })

  it('a set the list settled as it drew asks for no draw; a change after it, or a settle that needs one, does', () => {
    const m = model()
    const asked = () => m.held.asked()
    m.set((h) => ({ ...h, m: at(1) }))
    const before = asked(), drawn = m.held.get()
    // The list draws, and its render makes of that set another one (news ended a grey).
    m.held.drew(drawn)
    m.settled(drawn, { key: NODE, m: at(2) }, false)
    expect(m.held.get().m.deadline, 'the next draw reads it').toBe(2)
    expect(seen.at(-1), 'the cards hear of it, the list does not').toBe('cards 2')
    expect(asked(), 'no draw of the list for it').toBe(before)
    m.press((h) => ({ ...h, m: at(3) })); paint()
    expect(asked()).toBe(before + 1)
    const next = m.held.get(); m.held.drew(next)
    m.settled(next, { key: NODE, m: at(4) }, true)
    expect(asked()).toBe(before + 2)
  })
})

it('two records of a card differ for it only by what it draws, never by the list\'s own marks', () => {
  const stay = { row: { id: 'th-pear00000001' }, whole: true } as unknown as Stay
  expect(sameStay(stay, { ...stay, filed: true, done: true })).toBe(true)
  expect(sameStay(stay, { ...stay, whole: false })).toBe(false)
})
