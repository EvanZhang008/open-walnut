/**
 * A Threads list draws its first cards in the click's frame and the rest a few a frame after
 * (web/src/components/org/cards-soon.tsx). 2026-12-11: opening a task's Threads view took 500 to
 * 1,600 ms to its first frame in the Mac app, every card made before anything showed.
 */
import { describe, expect, it } from 'vitest'
import { createSoon } from '../../web/src/components/org/cards-soon'

/** Frames run by hand. */
function frames() {
  const queue: Array<() => void> = []
  return {
    frame: (cb: () => void) => { queue.push(cb); return () => { const i = queue.indexOf(cb); if (i >= 0) queue.splice(i, 1) } },
    run: () => { const cb = queue.shift(); cb?.(); return !!cb },
    size: () => queue.length,
  }
}

describe('cards soon', () => {
  it('draws the first cards at once and the rest a few each frame; a card that comes after draws at once', async () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 3)
    const places = Array.from({ length: 8 }, (_, i) => soon.take(`c${i}`))
    const drawn = () => places.filter((p) => soon.drawn(p)).length
    expect(drawn()).toBe(2)
    soon.start()
    soon.start()
    expect(f.size(), 'one run of frames, however many cards ask').toBe(1)
    f.run()
    expect(drawn()).toBe(5)
    f.run()
    expect(drawn()).toBe(8)
    expect(f.size()).toBe(0)
    soon.committed()
    expect(soon.drawn(soon.take('new'))).toBe(true)
  })

  it('a group opened later: its first cards at once, the rest after (2026-12-11 review: they never drew once the list had started empty)', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    soon.start()
    expect(f.size(), 'nothing waits: no frames').toBe(0)
    const places = ['a', 'b', 'c', 'd'].map((k) => soon.take(k))
    expect(places.map((p) => soon.drawn(p))).toEqual([true, true, false, false])
    soon.committed()
    soon.start()
    f.run()
    f.run()
    expect(places.every((p) => soon.drawn(p))).toBe(true)
  })

  it('a card keeps its place when drawn again (StrictMode, a move to another group), and one that comes while others wait takes its turn', () => {
    const f = frames()
    const soon = createSoon(f.frame, 1, 1)
    const a = soon.take('a')
    expect(soon.take('a')).toBe(a)
    const b = soon.take('b')
    const c = soon.take('c')
    soon.committed()
    soon.start()
    const late = soon.take('late')
    expect([soon.drawn(a), soon.drawn(b), soon.drawn(c), soon.drawn(late)]).toEqual([true, false, false, false])
    f.run()
    expect(soon.take('b')).toBe(b)
    expect([soon.drawn(b), soon.drawn(c), soon.drawn(late)]).toEqual([true, false, false])
    f.run(); f.run()
    expect(soon.drawn(late)).toBe(true)
  })

  it('a draw split into slices opens one window, and a small list leaves a later group its own', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    // One draw in two slices (a transition): still one window of 2.
    const first = ['a', 'b', 'c'].map((k) => soon.take(k))
    const sliced = ['d', 'e'].map((k) => soon.take(k))
    expect([...first, ...sliced].filter((p) => soon.drawn(p)).length).toBe(2)
    const small = createSoon(f.frame, 3, 1)
    small.take('x')
    small.committed()
    const group = ['g1', 'g2', 'g3', 'g4'].map((k) => small.take(k))
    expect(group.map((p) => small.drawn(p)), 'a fold opened after a list of one: its own first three').toEqual([true, true, true, false])
  })

  it('tells the cards each step, and stops when the list goes', () => {
    const f = frames()
    const soon = createSoon(f.frame, 1, 1)
    soon.take('a'); soon.take('b'); soon.take('c')
    let heard = 0
    soon.subscribe(() => { heard++ })
    soon.start()
    f.run()
    expect(heard).toBe(1)
    soon.stop()
    expect(f.size()).toBe(0)
  })

  it('a card on screen draws in the next step, before the cards above and below the view; a pressed one at once', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 2)
    const places = Array.from({ length: 12 }, (_, i) => soon.take(`c${i}`))
    soon.committed()
    // Scrolled to the middle while the list fills: cards 8 and 9 are on screen.
    soon.want(places[9]!)
    soon.want(places[8]!)
    soon.want(places[8]!)
    expect(f.size(), 'one run of frames').toBe(1)
    f.run()
    expect(places.map((p) => soon.drawn(p))).toEqual([true, true, false, false, false, false, false, false, true, true, false, false])
    // A press on a stand-in draws its card at once, no frame.
    let heard = 0
    soon.subscribe(() => { heard++ })
    soon.drawNow(places[11]!)
    expect(soon.drawn(places[11]!)).toBe(true)
    expect(heard).toBe(1)
    soon.drawNow(places[11]!)
    expect(heard, 'a drawn card is not drawn again').toBe(1)
    // The rest in their order; those drawn out of turn cost no share of a frame.
    let steps = 0
    while (f.run()) steps++
    expect(places.every((p) => soon.drawn(p))).toBe(true)
    // Cards 2 to 7 take three steps of two; 10 is the only one left past them (8, 9 and 11 drawn).
    expect(steps).toBe(4)
    expect(f.size()).toBe(0)
    soon.want(places[3]!)
    expect(f.size(), 'every card drawn: nothing to wait for').toBe(0)
  })

  it('cards the observer reports on screen: a frame\'s share draws at once, before any frame, the rest in the next step', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 2)
    const places = Array.from({ length: 12 }, (_, i) => soon.take(`c${i}`))
    soon.committed()
    soon.start()
    let heard = 0
    soon.subscribe(() => { heard++ })
    // A link brought cards 7 to 10 into view: 7 and 8 draw now, with one telling; 9 and 10 next.
    soon.seen([places[10]!, places[8]!, places[7]!, places[9]!, places[0]!])
    expect(heard).toBe(1)
    expect(places.map((p) => soon.drawn(p))).toEqual([true, true, false, false, false, false, false, true, true, false, false, false])
    f.run()
    expect(soon.drawn(places[9]!) && soon.drawn(places[10]!), 'the rest of the view first in the next step').toBe(true)
    expect(soon.drawn(places[2]!)).toBe(false)
    soon.seen([places[9]!])
    expect(heard, 'nothing new on screen: no telling').toBe(2)
  })

  it('a card a link asked for draws at once with the cards after it, so its jump finds the room below it', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 2)
    const places = Array.from({ length: 12 }, (_, i) => soon.take(`c${i}`))
    soon.committed()
    let heard = 0
    soon.subscribe(() => { heard++ })
    soon.drawFrom(places[8]!, 3)
    expect(heard).toBe(1)
    expect(places.map((p) => soon.drawn(p))).toEqual([true, true, false, false, false, false, false, false, true, true, true, false])
    soon.drawFrom(places[11]!, 3)
    expect(soon.drawn(places[11]!), 'the last card: only itself, nothing past the list').toBe(true)
    soon.drawFrom(places[8]!, 3)
    expect(heard, 'nothing new: no telling').toBe(2)
  })

  it('a draw that took places and never reached the page leaves no window open for the next one', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    soon.take('thrown-away')
    soon.start()
    f.run()
    const next = ['a', 'b', 'c'].map((k) => soon.take(k))
    expect(next.map((p) => soon.drawn(p))).toEqual([true, true, false])
  })

  it('a list that comes back for one card opens on that card: its cards take new places, the asked one and the ones after it drawn at once and the rest after, never every card it once drew', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    const keys = Array.from({ length: 6 }, (_, i) => `c${i}`)
    const before = keys.map((k) => soon.take(k))
    soon.committed()
    soon.start()
    while (f.run());
    expect(before.every((p) => soon.drawn(p)), 'the whole list is drawn').toBe(true)
    // The list left the page (its Tree stood in its place); it comes back for a card.
    soon.reopen()
    const after = keys.map((k) => soon.take(k))
    expect(after.map((p) => soon.drawn(p)), 'none of its first cards in the frame of his press').toEqual([false, false, false, false, false, false])
    expect(before.every((p) => soon.drawn(p)), 'a card still on the page keeps what it drew').toBe(true)
    // The card asked for, deep in the list, with the cards after it.
    soon.drawFrom(after[4]!, 2)
    expect(after.map((p) => soon.drawn(p))).toEqual([false, false, false, false, true, true])
    soon.committed()
    soon.start()
    while (f.run());
    expect(after.every((p) => soon.drawn(p))).toBe(true)
    // A group opened after that is a new list again: its first cards at once.
    const group = ['g0', 'g1', 'g2'].map((k) => soon.take(k))
    expect(group.map((p) => soon.drawn(p))).toEqual([true, true, false])
  })

  it('a reopen while cards still wait ends their frames, and the next cards start their own', () => {
    const f = frames()
    const soon = createSoon(f.frame, 1, 1)
    soon.take('a'); soon.take('b'); soon.take('c')
    soon.committed()
    soon.start()
    expect(f.size()).toBe(1)
    let told = 0
    soon.subscribe(() => { told++ })
    const waiting = soon.take('c')
    expect(soon.drawn(waiting)).toBe(false)
    soon.reopen()
    expect(f.size(), 'the frames of the list that left are over').toBe(0)
    expect(soon.drawn(waiting) && told > 0, 'a card still on the page that waited is drawn, and told').toBe(true)
    const again = ['a', 'b', 'c'].map((k) => soon.take(k))
    expect(again.map((p) => soon.drawn(p))).toEqual([false, false, false])
    soon.committed()
    soon.start()
    while (f.run());
    expect(again.every((p) => soon.drawn(p))).toBe(true)
  })

  it('a list that comes back at a card it names draws that card and a frame\'s share after it in the same draw, with no link asking', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    const keys = Array.from({ length: 8 }, (_, i) => `c${i}`)
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.start()
    while (f.run());
    // He left the list at c5 and comes back by the switch.
    soon.reopen('c5')
    const after = keys.map((k) => soon.take(k))
    expect(after.map((p) => soon.drawn(p))).toEqual([false, false, false, false, false, true, true, false])
    soon.committed()
    soon.start()
    while (f.run());
    expect(after.every((p) => soon.drawn(p))).toBe(true)
  })

  it('a reopen is the state of the draw that follows it: once that draw is on the page it is over, whether or not a card took a place', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    soon.reopen()
    // The list came back with no card to draw (every group folded).
    soon.committed()
    const group = ['g0', 'g1', 'g2'].map((k) => soon.take(k))
    expect(group.map((p) => soon.drawn(p)), 'a group opened later is a new list: its first cards at once').toEqual([true, true, false])
    // And a card that comes after a draw that did take places is not drawn early by a reopen long over.
    soon.committed()
    soon.start()
    while (f.run());
    soon.reopen('x1')
    const back = ['x0', 'x1', 'x2', 'x3'].map((k) => soon.take(k))
    soon.committed()
    expect(back.map((p) => soon.drawn(p))).toEqual([false, true, true, false])
    expect(soon.drawn(soon.take('x4')), 'a card that comes after that draw takes its turn').toBe(false)
  })

  it('a list left at its start comes back as a new list: its first cards at once, the rest after, never every card it once drew', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    const keys = ['a', 'b', 'c', 'd']
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.start()
    while (f.run());
    soon.reopen(undefined, true)
    const after = keys.map((k) => soon.take(k))
    expect(after.map((p) => soon.drawn(p))).toEqual([true, true, false, false])
  })
})
