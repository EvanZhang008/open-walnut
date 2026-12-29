/** When he wrote to a task in words that speak to one question of it, told by the id his message names (src/core/sessions/person-inputs.ts). Invented garden data. */
import { describe, expect, it } from 'vitest'
import { personInputStamp, type InputRecord } from '../../../src/core/sessions/person-input-stamp.js'
import { namesRows, reportQuestionIds, spokeAt, spokeTimes } from '../../../src/core/sessions/person-inputs.js'
import { wordsItemId } from '../../../src/core/action-needed.js'

const T = (min: number) => new Date(Date.UTC(2027, 0, 2, 9, min)).toISOString()
const FENCE = 'ask-fence01', SHEARS = 'ask-shears1'
const wrote = (...inputs: Array<[min: number, row?: string, chat?: true]>): InputRecord =>
  inputs.reduce<InputRecord>((rec, [min, row, chat]) => ({ ...rec, ...personInputStamp(rec, T(min), [{ row, chat }]) }), {})
type Threads = Parameters<typeof spokeTimes>[1]
const filed = (...messages: object[]): Threads => [{ messages: messages.map((m, i) => ({ id: `tm-${i}`, at: T(0), text: 'Oil', ...m })) }] as never

describe('which question his input spoke to', () => {
  const rec = wrote([1, 'qm-1', true], [2, 'qm-2', true])
  it.each<[string, object]>([
    ['the id his press named', { answers: { ask_id: FENCE } }],
    ['the question it was filed on', { onQuestion: { askId: FENCE } }],
    ['the question it was filed on, for his thanks', { onQuestion: { askId: FENCE, thanks: true }, took: { askId: FENCE } }],
    ['what it took off the card', { took: { askId: FENCE } }],
    ['the pick it changed', { repick: { askId: FENCE, was: 'Paint', options: ['Paint', 'Oil'] } }],
  ])('%s: it speaks to that one alone', (_how, named) => {
    const threads = filed({ key: 'qm-2', ...named })
    expect(spokeAt([rec], threads, [FENCE])).toBe(T(2))
    expect(spokeAt([rec], threads, [SHEARS])).toBe(T(1))
    expect(spokeTimes([{}], threads, [FENCE]), 'read where it is filed, though the session keeps it no more').toEqual([T(0)])
    expect(spokeAt([rec], threads, [])).toBe(T(1))
  })
  it('a line that names none, or is filed nowhere, speaks to every question', () => {
    expect(spokeAt([rec], filed({ key: 'qm-2' }), [SHEARS])).toBe(T(2))
    expect(spokeAt([rec], [], [SHEARS])).toBe(T(2))
  })
  it('asked for words that name it alone, such a line counts for none; his press, his words in its box and those on its card do', () => {
    const named = (recs: InputRecord[], threads: Threads, id: string) => spokeAt(recs, threads, [id], true)
    expect(named([rec], filed({ key: 'qm-2' }), SHEARS)).toBeUndefined()
    expect(named([{ humanInputAt: T(2), chatInputAt: T(2) }], [], SHEARS), 'nor one no row is kept of').toBeUndefined()
    expect(named([rec], filed({ key: 'qm-2', answers: { ask_id: FENCE } }), FENCE)).toBe(T(2))
    expect(named([{ personInputs: [{ at: T(2), row: 'qm-2', chat: true, to: FENCE }] }], [], FENCE)).toBe(T(2))
    expect(named([rec], [{ reportAsk: { id: SHEARS }, messages: [{ id: 'tm-1', at: T(2), text: 'The small ones', via: 'follow-up', key: 'qm-2' }] }] as never, SHEARS)).toBe(T(2))
  })
  it('one he took back speaks to none, whether it named a question or not', () => {
    const delivery = { state: 'dropped', at: T(3), withdrawn: true }
    expect(spokeAt([wrote([2, 'qm-2', true])], filed({ key: 'qm-2', answers: { ask_id: FENCE }, delivery }), [FENCE])).toBeUndefined()
    expect(spokeAt([wrote([2, 'qm-2', true])], filed({ key: 'qm-2', via: 'chat', delivery }), [FENCE])).toBeUndefined()
  })
  it('words typed on a card speak to the question of that card alone, none when it asks nothing', () => {
    const on = (card: object): Threads => [{ ...card, messages: [{ id: 'tm-1', at: T(2), text: 'Is it dry?', via: 'follow-up', key: 'qm-2' }] }] as never
    const one = [wrote([2, 'qm-2', true])]
    expect(spokeAt(one, on({}), [SHEARS])).toBeUndefined()
    expect([spokeAt(one, on({ askId: FENCE }), [SHEARS]), spokeAt(one, on({ askId: FENCE }), [FENCE])]).toEqual([undefined, T(2)])
    expect(spokeAt(one, on({ reportAsk: { id: SHEARS } }), [SHEARS])).toBe(T(2))
  })
  it('a letter\'s answer, filed nowhere or on no question, speaks to none', () => {
    expect(spokeAt([wrote([2, 'qm-2'])], [], [SHEARS])).toBeUndefined()
    expect(spokeAt([{ ...wrote([2, 'qm-2']), chatInputAt: T(1) }], filed({ key: 'qm-2' }), [SHEARS])).toBeUndefined()
  })
  it('words that went to another task with their card speak to the question they did before', () => {
    const shell = [{ messages: [], movedTo: { said: [{ rows: ['qm-2'], to: [FENCE] }, { rows: ['qm-3'] }] } }] as never
    expect(spokeAt([wrote([2, 'qm-2', true])], shell, [SHEARS])).toBeUndefined()
    expect(spokeAt([wrote([2, 'qm-2', true])], shell, [FENCE])).toBe(T(2))
    expect(spokeAt([wrote([3, 'qm-3', true])], shell, [SHEARS])).toBe(T(3))
  })
  it('a row that carried several replies speaks to each question they answer', () => {
    const row = { state: 'delivered', at: T(3), queued: 'qm-2' }
    const two = filed({ answers: { ask_id: FENCE }, delivery: row }, { answers: { ask_id: SHEARS }, delivery: row })
    const one = [wrote([2, 'qm-2', true])]
    expect([spokeAt(one, two, [FENCE]), spokeAt(one, two, [SHEARS]), spokeAt(one, two, ['ask-other01'])]).toEqual([T(2), T(2), undefined])
  })
  it('several rows of one send are kept each, and one sent again stands once, at its newest time', () => {
    const both: InputRecord = personInputStamp({}, T(1), [{ row: 'qm-1', chat: true }, { row: 'qm-2' }])
    expect(both.personInputs).toEqual([{ at: T(1), row: 'qm-1', chat: true }, { at: T(1), row: 'qm-2' }])
    const again = personInputStamp(both, T(4), [{ row: 'qm-1', chat: true }])
    expect(again).toMatchObject({ humanInputAt: T(4), chatInputAt: T(4), personInputs: [{ at: T(1), row: 'qm-2' }, { at: T(4), row: 'qm-1' }] })
  })
  it('a session an older Walnut stamped, before or after this one, is read by its time alone', () => {
    const threads = filed({ key: 'qm-2', answers: { ask_id: FENCE } })
    expect(spokeAt([{ humanInputAt: T(1), chatInputAt: T(1) }], threads, [SHEARS])).toBe(T(1))
    expect(spokeAt([{ humanInputAt: T(1) }], threads, [SHEARS]), 'not typed in the chat').toBeUndefined()
    const after = { ...wrote([2, 'qm-2']), humanInputAt: T(4), chatInputAt: T(4) }
    expect(spokeAt([after], threads, [SHEARS])).toBe(T(4))
    // The stamp from before it stays known once his press comes behind it.
    const before: InputRecord = { humanInputAt: T(1), ...personInputStamp({ humanInputAt: T(1), chatInputAt: T(1) }, T(2), [{ row: 'qm-2', chat: true }]) }
    expect(spokeTimes([before], threads, [SHEARS])).toEqual([T(1)])
  })
  it('the newest inputs are kept, and threads are read only for those that name a row', () => {
    const many = wrote(...Array.from({ length: 30 }, (_, i): [number, string] => [i, `qm-${i}`]))
    expect(many.personInputs!.map((i) => i.row)).toEqual(Array.from({ length: 20 }, (_, i) => `qm-${i + 10}`))
    expect([namesRows([many], T(29)), namesRows([many], T(30)), namesRows([{ humanInputAt: T(3) }])]).toEqual([true, false, false])
  })
  it('a question that stands from an older report goes by its item\'s id on its card: his answer to that is his answer to it', () => {
    const ask = 'Who sharpens the shears?'
    expect(reportQuestionIds({ ask_id: SHEARS, ask } as never)).toEqual([SHEARS, wordsItemId(ask)])
  })
})
