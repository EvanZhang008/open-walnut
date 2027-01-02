/**
 * Guard: one clock ends a greyed card (web/src/components/org/stay-minute.ts), one minute after the last press on that card.
 *  - Nothing else arms an end: `armDeadline` is called there and for the copy of a card the node took from under his eyes
 *    (leave-motion-stay.ts), which is no card of the list any more. A second caller, or a timer of its own in a file of the stays,
 *    is a second clock: cards would leave at an end their ring does not show.
 *  - The time is said once, ACK_STAY_MS; who else reads it is listed here with its reason.
 *  - The clock lets go with no motion and never as a Hide all: a fading copy keeps its room, and the list's keeper would read
 *    heights that are about to go, so what he reads would move.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'

const ORG = path.resolve(import.meta.dirname, '../../web/src/components/org')
const src = new Map(fs.readdirSync(ORG).filter((f) => /\.tsx?$/.test(f)).map((f) => [f, blankComments(fs.readFileSync(path.join(ORG, f), 'utf8'))] as const))
const naming = (re: RegExp, but: readonly string[] = []) => [...src].filter(([f, s]) => !but.includes(f) && re.test(s)).map(([f]) => f).sort()

describe('a greyed card has one clock', () => {
  it('arms its end in stay-minute.ts alone', () => {
    expect(naming(/\barmDeadline\(/, ['stay-clock.ts'])).toEqual(['leave-motion-stay.ts', 'stay-minute.ts'])
    expect(src.get('stay-minute.ts')!.match(/\barmDeadline\(/g)).toHaveLength(1)
  })
  it('has no timer of its own in any other file of the stays', () => {
    const TIMERS: Record<string, string> = {
      'ack-stay-focus.ts': 'keeps the focus in a field while the page draws; ends no stay',
      'stay-clock.ts': 'the one timeout armDeadline sets',
      'stay-minute.ts': 'the clock',
      'stay-ring.tsx': 'draws the time left; ends nothing',
    }
    const stays = naming(/\bset(Timeout|Interval)\(/).filter((f) => /stay|^useAckStay/.test(f))
    expect(stays).toEqual(Object.keys(TIMERS).sort())
  })
  it('says how long once', () => {
    const READS = ['ThreadGroupHead.tsx', 'ack-stay-draw.ts', 'ack-stay-ends.ts', 'ack-stay-place.ts', 'ack-stay.ts', 'answered-there-stay.ts', 'gone-stay.ts', 'leave-motion-stay.ts', 'stay-ring.tsx', 'useAckStay.tsx']
    expect(naming(/\bACK_STAY_MS\b/)).toEqual(READS.sort())
    expect(src.get('ack-stay.ts')).toMatch(/export const ACK_STAY_MS = 60_000;/)
  })
  it('lets go with no motion, never as his Hide all', () => {
    const s = src.get('stay-minute.ts')!
    expect(s.match(/\bnoteReleased\(/g)).toHaveLength(1)
    expect(s).toMatch(/noteReleased\([^;]*still: true/)
    expect(s).not.toMatch(/\bnoteCleared\b|\.scrollTop\s*=|\bscroll(To|By|IntoView)\(/)
  })
  it('holds a card by the shared reading test, never one of its own', () => {
    expect(src.get('stay-minute.ts')).toMatch(/\breadsHere\(/)
    expect(src.get('stay-minute.ts')).not.toMatch(/getBoundingClientRect/)
  })
  it('holds the middle line, never the card that leaves: under his pointer, with the focus of a key, or pressed last', () => {
    // The one commit it draws goes through minute-going.ts, and the list's keeper asks that before anything the pointer or a press says.
    expect(src.get('stay-minute.ts')!.match(/\bof\.set\(/g)).toHaveLength(1)
    expect(src.get('stay-minute.ts')).toMatch(/goAroundHisLine\(boxes, \(\) => of\.set\(/)
    const card = src.get('useThreadsHold.ts')!, from = card.indexOf('export function readCard('), asks = card.indexOf('if (minuteGoes())', from)
    expect(asks).toBeGreaterThan(from)
    expect(card.slice(from, asks)).not.toMatch(/elementFromPoint\(|return (card|pressed)/)
  })
  it('runs in no card inside a chat, and draws no ring there', () => {
    const calls = [...src].flatMap(([f, s]) => (s.match(/\buseAckStay\((?!served: )[^\n]*/g) ?? []).map((line) => [f, line] as const))
    expect(calls.filter(([f]) => f === 'ThreadRefCard.tsx').every(([, line]) => /\bnoClock: true\b/.test(line))).toBe(true)
    expect([...new Set(calls.filter(([, line]) => /\bnoClock\b/.test(line)).map(([f]) => f))], 'only there').toEqual(['ThreadRefCard.tsx'])
  })
})
