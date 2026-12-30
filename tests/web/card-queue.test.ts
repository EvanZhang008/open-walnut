/** One thread at a time (web/src/components/org/card-queue.ts): only his press changes the card on show. */
import { describe, expect, it } from 'vitest'
import { comesBack, dealtWith, goOn, openQueue, placeOf, rest, stepTo, takeIn, takenBack, type QueuedThread } from '../../web/src/components/org/card-queue'

const ask = (id: string): QueuedThread => ({ id, decides: true })
const read = (id: string): QueuedThread => ({ id, decides: false })
const none = new Set<string>()
const open = () => openQueue([read('gate'), ask('roses'), read('pond'), ask('fence')])

describe('one thread at a time', () => {
  it('opens on what he decides, then what he reads; on the one he left, while it is his', () => {
    expect(open()).toEqual({ ids: ['roses', 'fence', 'gate', 'pond'], at: 'roses' })
    expect(openQueue([ask('roses'), read('gate')], 'gate').at).toBe('gate')
    expect(openQueue([ask('roses')], 'gone').at).toBe('roses')
    expect(openQueue([]).at).toBeNull()
  })

  it('decide one, and the next is there; after the last, one he skipped; then none', () => {
    let q = stepTo(open(), 1)
    expect(placeOf(q)).toEqual({ at: 2, of: 4 })
    q = dealtWith(q)
    expect(q.at).toBe('gate')
    q = dealtWith(dealtWith(q))
    expect(q).toEqual({ ids: ['roses'], at: 'roses' })
    expect(dealtWith(q)).toEqual({ ids: [], at: null })
  })

  it('steps both ways round, and stays with one card', () => {
    expect(stepTo(open(), -1).at).toBe('pond')
    const one = openQueue([ask('roses')])
    expect(stepTo(one, 1)).toBe(one)
  })

  it('news never changes the card on show: new ones go last, one handled elsewhere leaves, the one he reads stays', () => {
    const q = takeIn(open(), [ask('shed'), read('pond'), ask('fence')], none)
    expect(q).toEqual({ ids: ['roses', 'fence', 'pond', 'shed'], at: 'roses' })
    expect(dealtWith(q).ids).not.toContain('roses')
    const same = open()
    expect(takeIn(same, [read('gate'), ask('roses'), read('pond'), ask('fence')], none)).toBe(same)
  })

  it('one he answered does not come back while the server still lists it', () => {
    const q = dealtWith(open())
    expect(takeIn(q, [ask('roses'), ask('fence'), read('gate'), read('pond')], new Set(['roses']))).toBe(q)
  })

  it('taken back: on show again, the one he was on right after it', () => {
    const q = takenBack(dealtWith(open()), 'roses')
    expect(q).toEqual({ ids: ['roses', 'fence', 'gate', 'pond'], at: 'roses' })
    expect(takenBack({ ids: [], at: null }, 'roses')).toEqual({ ids: ['roses'], at: 'roses' })
  })

  it('a voice that failed comes next, never in place of the card he is on', () => {
    expect(comesBack(dealtWith(open()), 'roses')).toEqual({ ids: ['fence', 'roses', 'gate', 'pond'], at: 'fence' })
  })

  it('through with all: what comes then waits for his press', () => {
    const through = { ids: [], at: null }
    const q = takeIn(comesBack(through, 'roses'), [ask('roses'), ask('shed')], none)
    expect(q.at).toBeNull()
    expect(rest(q)).toBe(2)
    expect(goOn(q).at).toBe('roses')
  })
})
