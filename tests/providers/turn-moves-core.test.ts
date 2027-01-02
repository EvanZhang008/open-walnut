/** When each session here went to work, came to rest and ended, read off its snapshots (turn-moves-core.ts). */
import { describe, expect, it } from 'vitest'
import { createTurnMoves, turnEndOf, type MoveSnapshot } from '../../src/providers/turn-moves-core.js'

const T0 = Date.parse('2026-12-20T12:00:00.000Z')
const idle = (endOffset: number | null, over: Record<string, unknown> = {}): MoveSnapshot => ({ cliState: 'idle', turnActive: false, streamEpoch: 'e1', lastResult: endOffset === null ? null : { isError: false, aborted: false, endOffset, ...over } })
const working: MoveSnapshot = { cliState: 'running', turnActive: true, streamEpoch: 'e1', lastResult: null }

function world() {
  let t = T0
  const m = createTurnMoves(() => t)
  const at = (s: number, snap: MoveSnapshot, began = true): void => { t = T0 + s * 1000; m.note('sid-bed', snap, began) }
  const seen = (): string[] => m.of('sid-bed').map((x) => `${(Date.parse(x.at) - T0) / 1000} ${x.state}${x.end ? ` ${x.end}` : ''}`)
  return { m, at, seen }
}

describe('the moves of a session', () => {
  it('a turn\'s start and end, and its process\'s end; a look that changes neither adds none', () => {
    const w = world()
    w.at(1, working)
    w.at(2, { ...working, cliState: 'waiting' })
    w.at(3, idle(10))
    w.at(4, idle(10))
    w.at(5, working)
    w.at(6, idle(20, { aborted: true }))
    w.at(7, { ...idle(20), cliState: 'dead' })
    expect(w.seen()).toEqual(['7 stopped', '6 idle interrupted', '5 working', '3 idle completed', '1 working'])
  })

  it('a whole turn between two looks is a turn; a stream written anew is none', () => {
    const w = world()
    w.at(1, idle(10))
    w.at(2, idle(20))
    expect(w.seen()).toEqual(['2 idle completed', '2 working', '1 idle completed'])
    w.at(3, { ...idle(5), streamEpoch: 'e2' })
    expect(w.seen()).toHaveLength(3)
  })

  it('a process only taken over has no time for the state it was found in', () => {
    const w = world()
    w.at(1, working, false)
    expect(w.seen()).toEqual([])
    w.at(2, idle(10), false)
    expect(w.seen()).toEqual(['2 idle completed'])
  })

  it('how a turn ended is said only where its result tells', () => {
    expect([null, { isError: false }, { isError: true }, { isError: false, aborted: true }, { isError: false, aborted: false }].map(turnEndOf)).toEqual([undefined, undefined, 'failed', 'interrupted', 'completed'])
  })

  it('keeps a few moves of each of a bounded number of sessions', () => {
    const w = world()
    for (let i = 1; i < 30; i++) w.at(i, i % 2 ? working : idle(i))
    expect(w.seen()).toHaveLength(6)
    for (let i = 0; i < 1_000; i++) w.m.note(`sid-${i}`, working, true)
    expect(w.seen()).toEqual([])
    expect(w.m.of('sid-999')).toHaveLength(1)
  })
})
