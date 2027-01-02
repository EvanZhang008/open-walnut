/** What was drawn whole stays whole (web/src/components/org/drawn-open.ts; 2026-12-23). */
import { describe, expect, it } from 'vitest'
import { cardFolds, drawnRun, firstDrawn } from '../../web/src/components/org/drawn-open'
import { sentNow } from '../../web/src/components/org/sent-in-place'
import { noteReleased } from '../../web/src/components/org/ack-stay-release'

const box = (key: string) => ({ key, ackId: `ack-${key}` })
const quiet = (...keys: string[]) => (b: { key: string }) => keys.includes(b.key)

describe('a card and its messages stay as the page first drew them', () => {
  it('a message read later stays whole; one read before is a line; one that joins read is whole', () => {
    expect([...firstDrawn('th-a', { open: [box('b')], earlier: [box('a')] }, quiet('a'), () => ['a']).lines]).toEqual(['a'])
    const later = firstDrawn('th-a', { open: [], earlier: [box('a'), box('b'), box('mine')] }, quiet('a', 'b', 'mine'), () => ['a', 'b', 'mine'])
    expect([[...later.lines], [...later.past]]).toEqual([['a'], ['a']])
  })
  it('a line with news is drawn whole, and stays so once read', () => {
    firstDrawn('th-b', { open: [], earlier: [box('a')] }, quiet('a'), () => [])
    expect(firstDrawn('th-b', { open: [box('a')], earlier: [] }, quiet(), () => []).lines.size).toBe(0)
    expect(firstDrawn('th-b', { open: [], earlier: [box('a')] }, quiet('a'), () => []).lines.size).toBe(0)
  })
  it('his Hide all folds: of a card, or of one message of it', () => {
    for (const [id, release] of [['th-c', () => noteReleased(['th-c'])], ['th-d', () => noteReleased([], [['th-d', 'ack-a']])]] as const) {
      firstDrawn(id, { open: [box('a')], earlier: [] }, quiet(), () => [])
      release()
      expect([...firstDrawn(id, { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).lines], id).toEqual(['a'])
    }
  })
  it('his own fold, opened again, draws its messages anew: what he read meanwhile is behind Load earlier', () => {
    cardFolds('th-f', false, false)
    firstDrawn('th-f', { open: [box('a')], earlier: [] }, quiet(), () => [])
    expect(firstDrawn('th-f', { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).past.size, 'in front of him it stays').toBe(0)
    cardFolds('th-f', true, true)
    cardFolds('th-f', false, true)
    expect([...firstDrawn('th-f', { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).past]).toEqual(['a'])
  })
  it('a card folds by its word only until it is drawn open; his own fold and Hide all still fold it', () => {
    expect(cardFolds('th-e', true, false)).toBe(true)
    expect(cardFolds('th-e', false, false)).toBe(false)
    expect(cardFolds('th-e', true, false), 'its word turned: it stays open').toBe(false)
    expect(cardFolds('th-e', true, true), 'his own fold').toBe(true)
    expect(cardFolds('th-e', false, true)).toBe(false)
    noteReleased(['th-e'])
    expect(cardFolds('th-e', true, false), 'Hide all').toBe(true)
  })
  it('what he sent from a Request joins it, whatever it is filed as; what else comes for a Request goes into it at once, never a second one of its name', () => {
    const mine = (key: string, id: string, text: string) => ({ ...box(key), messages: [{ id, text }] })
    const thread = { id: 'th-s', messages: [{ id: 'a', text: 'Is it pruned?' }] } as never
    const run = (b: { key: string }) => (b.key === 'c' ? 'a' : b.key)
    const was = mine('a', 'a', 'Is it pruned?')
    firstDrawn('th-s', { open: [was], earlier: [] }, quiet(), () => [], run)
    sentNow(thread, 'And this one?', { from: 'reply', run: 'a' })
    const now = firstDrawn('th-s', { open: [was, mine('l', 'local-1', 'And this one?'), mine('b', 'b', 'And this one?'), mine('c', 'c', 'Ask again')], earlier: [] }, quiet(), () => [], run)
    expect([...now.runs]).toEqual([['a', 'a'], ['l', 'a'], ['b', 'a'], ['c', 'a']])
  })
  it('a new question stands in its own Request, never in that of the one before it', () => {
    const ask = (at: string, run: string) => ({ ...box('decision'), kind: 'decision', at, run })
    const run = (b: { key: string; run?: string }) => b.run ?? b.key
    firstDrawn('th-q', { open: [ask('2026-12-28T10:00:00.000Z', 'first')], earlier: [] }, quiet(), () => [], run)
    const next = ask('2026-12-28T11:00:00.000Z', 'second')
    firstDrawn('th-q', { open: [next], earlier: [] }, quiet(), () => [], run)
    expect(drawnRun('th-q', next)).toBe('second')
  })
  it('the same question put again under another message stays in the Request it is read in, by its id, or its words where one was stored with none', () => {
    const ask = (askOf: string | undefined, run: string, asking: object) => ({ ...box('decision'), kind: 'decision', at: '2026-12-28T10:00:00.000Z', ...(askOf ? { askOf } : {}), asking, run })
    const run = (b: { key: string; run?: string }) => b.run ?? b.key
    const [A, B] = [{ ask: 'Which gate?' }, { askId: 'ak-1', ask: 'Which gate?' }]
    for (const [id, first, next, where] of [['th-r1', ask(undefined, 'one', A), ask('rp-2', 'two', B), 'one'], ['th-r2', ask('rp-1', 'one', B), ask('rp-2', 'two', { ...B, ask: 'Which of the gates?' }), 'one'], ['th-r3', ask('rp-1', 'one', B), ask('rp-2', 'two', { askId: 'ak-2', ask: 'Which gate?' }), 'two']] as const) {
      firstDrawn(id, { open: [first], earlier: [] }, quiet(), () => [], run)
      firstDrawn(id, { open: [next], earlier: [] }, quiet(), () => [], run)
      expect(drawnRun(id, next), id).toBe(where)
    }
  })
})
