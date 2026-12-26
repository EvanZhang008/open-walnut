/**
 * A Request of a card is kept as drawn only while nothing it draws changed (web/src/components/org/request-row-kept.tsx):
 * every prop that says something else draws it again, one made anew with the same words does not. Invented garden data.
 */
import { createElement } from '../../web/node_modules/react/index.js'
import { describe, expect, it } from 'vitest'
import { sameRequest } from '../../web/src/components/org/request-row-kept'

type Kept = Parameters<typeof sameRequest>[0]
const Word = () => null
const Other = () => null
const NOW = Date.parse('2026-11-06T09:30:05.000Z')
const box = { key: 'tm-pear00000001' }
const boxes = {}, conv = {}
const base = (): Kept => ({
  id: 'r1', rests: false, done: false, grey: false, heads: null, t: box, state: box, leave: box, tasks: boxes, reply: null, fromFoot: boxes, now: NOW,
  run: [{ b: box, earlier: false }], readWith: { id: 'tm-pear00000001', at: 'x' },
  status: createElement(Word as never, { id: 'th-pear', s: { status: 'read' }, now: NOW }),
  snooze: { waits: false, onSelect: () => {} }, words: () => null, onShow: () => {}, made: [boxes, conv, null, false],
}) as unknown as Kept
const word = (type: unknown, props: object) => createElement(type as never, props as never)

describe('one Request of a card', () => {
  it('drawn again by its card with the same words: kept', () => {
    expect(sameRequest(base(), base())).toBe(true)
    expect(sameRequest(base(), { ...base(), now: NOW + 20_000 }), 'the same minute').toBe(true)
  })
  const changes: Array<[string, Partial<Record<keyof Kept, unknown>>]> = [
    ['its thread', { t: {} }], ['the write keys', { leave: {} }], ['its Reply', { reply: {} }], ['what he sent from the foot', { fromFoot: [] }], ['the list', { state: {} }], ['the tasks', { tasks: {} }],
    ['its name', { heads: {} }], ['folds', { done: true }], ['rests', { rests: true }], ['greys', { grey: true }],
    ['a message more', { run: [{ b: box, earlier: false }, { b: {}, earlier: false }] }], ['a message read', { run: [{ b: box, earlier: true }] }], ['a new box', { run: [{ b: { ...box }, earlier: false }] }],
    ['its status word', { status: word(Word, { id: 'th-pear', s: { status: 'acknowledged' }, now: NOW }) }], ['another part says it', { status: word(Other, { id: 'th-pear', s: { status: 'read' }, now: NOW }) }], ['no status', { status: null }],
    ['its Snooze', { snooze: { waits: true, onSelect: () => {} } }], ['no Snooze', { snooze: null }], ['what reads it', { readWith: null }],
    ['the card\'s boxes', { made: [{}, conv, null, false] }], ['the card\'s conversations', { made: [boxes, {}, null, false] }], ['the next minute', { now: NOW + 60_000 }],
  ]
  it.each(changes)('%s changed: drawn again', (_what, change) => {
    expect(sameRequest(base(), { ...base(), ...change } as Kept)).toBe(false)
  })
})
