/**
 * A Threads list draws its first cards in the click's frame and the rest a few a frame after
 * (web/src/components/org/cards-soon.tsx). 2026-12-11: opening a task's Threads view took 500 to
 * 1,600 ms to its first frame in the Mac app, every card made before anything showed.
 */
import { describe, expect, it } from 'vitest'
import { AT_WORK_MS, createPace, createSoon } from '../../web/src/components/org/cards-soon'

/** Frames run by hand. */
function frames() {
  const queue: Array<() => unknown> = []
  return {
    frame: (cb: () => unknown) => { queue.push(cb); return () => { const i = queue.indexOf(cb); if (i >= 0) queue.splice(i, 1) } },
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

  it('cards out of sight wait while he is at work, and come outward from the card he is at, never from the top of the list', () => {
    const f = frames()
    let share = 0
    const soon = createSoon(f.frame, 2, 2, { share: () => share, room: () => Infinity })
    const keys = Array.from({ length: 12 }, (_, i) => `c${i}`)
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.reopen('c6')
    const places = keys.map((k) => soon.take(k))
    soon.committed()
    soon.start()
    const drawn = () => places.flatMap((p, i) => (soon.drawn(p) ? [i] : []))
    expect(drawn()).toEqual([6, 7, 8])
    f.run(); f.run()
    expect(drawn(), 'he scrolls: nothing out of sight draws').toEqual([6, 7, 8])
    expect(f.size(), 'and the frames go on, for when he stops').toBe(1)
    // What he scrolls to draws all the same.
    soon.want(places[10]!)
    f.run()
    expect(drawn()).toEqual([6, 7, 8, 10])
    share = 1
    const order: number[] = []
    for (let was = drawn(); f.run(); was = drawn()) order.push(...drawn().filter((i) => !was.includes(i)))
    expect(order, 'below him first, then upward').toEqual([9, 11, 5, 4, 3, 2, 1, 0])
  })

  it('a step that held the frame leaves the next one free and draws one card after it; cheap ones draw more', () => {
    let now = 1_000
    const pace = createPace(() => now)
    expect(pace.share()).toBe(1)
    pace.ran(5); pace.ran(5); pace.ran(5); pace.ran(5)
    expect(pace.share(), 'never more than a frame\'s share').toBe(3)
    pace.ran(80)
    expect([pace.share(), pace.share()]).toEqual([0, 1])
    pace.his()
    now += AT_WORK_MS - 1
    expect(pace.share()).toBe(0)
    now += 1
    expect(pace.share()).toBe(1)
  })

  it('the card read draws in the press, however tall the one above it that the view\'s top cuts', () => {
    const f = frames()
    const soon = createSoon(f.frame, 6, 3, { share: () => 1, room: () => 900 })
    const keys = Array.from({ length: 8 }, (_, i) => `c${i}`)
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.keepHeights('list', 400, keys.map((k) => [k, k === 'c2' ? 2000 : 500]))
    // The last 300 px of c2 show, and he reads c3 under it.
    soon.reopen('c2', false, 300, { view: 'list', width: 400, reads: 'c3' })
    expect(keys.map((k) => soon.drawn(soon.take(k)))).toEqual([false, false, true, true, true, false, false, false])
  })

  it('the card he writes in draws in the press, wherever it stands', () => {
    const f = frames()
    const soon = createSoon(f.frame, 2, 1)
    const keys = Array.from({ length: 9 }, (_, i) => `c${i}`)
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.reopen(undefined, true, 0, { view: 'time-thread', width: 400, writes: 'c7' })
    expect(keys.filter((k) => soon.drawn(soon.take(k)))).toEqual(['c0', 'c1', 'c7'])
    soon.committed()
    soon.reopen('c4', false, 0, { view: 'list', width: 400, writes: 'c1' })
    expect(keys.filter((k) => soon.drawn(soon.take(k)))).toEqual(['c1', 'c4', 'c5'])
  })

  it('only a step that drew a card says what one costs', () => {
    const f = frames()
    const drew: boolean[] = []
    let share = 1
    const soon = createSoon((cb) => f.frame(() => { drew.push(cb()) }), 1, 2, { share: () => share, room: () => Infinity })
    ;['a', 'b', 'c'].forEach((k) => soon.take(k))
    soon.committed()
    soon.start()
    f.run()
    share = 0
    f.run(); f.run()
    share = 2
    f.run()
    expect(drew).toEqual([true, false, false, true])
  })

  it('a view he comes back to draws at once only the cards that fill the window, by the heights they had, and holds the room of the rest', () => {
    const f = frames()
    const soon = createSoon(f.frame, 6, 3, { share: () => 1, room: () => 900 })
    const keys = Array.from({ length: 8 }, (_, i) => `c${i}`)
    keys.forEach((k) => soon.take(k))
    soon.committed()
    soon.keepHeights('list', 400, keys.map((k) => [k, 500]))
    soon.reopen(undefined, true, 0, { view: 'list', width: 400 })
    const back = keys.map((k) => soon.take(k))
    expect(back.map((p) => soon.drawn(p)), 'two cards of 500 fill 900').toEqual([true, true, false, false, false, false, false, false])
    expect(soon.heightOf('c5')).toBe(500)
    soon.committed()
    // Left again with most cards still titles: only the two drawn are read, and one of them comes back otherwise.
    soon.keepHeights('list', 400, [['c0', 300], ['c1', 0]])
    soon.reopen(undefined, true, 0, { view: 'list', width: 400 })
    expect(['c0', 'c1', 'c5'].map((k) => soon.heightOf(k)), 'the titles keep what was known of them').toEqual([300, undefined, 500])
    // Another view has heights of its own; this one's are told of it only where one rule folds both.
    soon.reopen(undefined, true, 0, { view: 'time-thread', width: 400 })
    expect(soon.heightOf('c5')).toBeUndefined()
    soon.reopen(undefined, true, 0, { view: 'time-thread', width: 400, others: true })
    expect(soon.heightOf('c5')).toBe(500)
    // Another width breaks its lines elsewhere: the heights say nothing there.
    soon.reopen(undefined, true, 0, { view: 'list', width: 300, others: true })
    expect(soon.heightOf('c5')).toBeUndefined()
    expect(keys.map((k) => soon.take(k)).filter((p) => soon.drawn(p)).length).toBe(6)
  })
})
