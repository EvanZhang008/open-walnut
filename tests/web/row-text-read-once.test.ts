/**
 * A chat reads each row's text once, not on every pass (2026-12-10). The history walk
 * asks every saved row what its words are once the reply tag and the turn-end line are
 * off (an answer, the no-action line alone, or nothing), and every person's row which
 * Walnut notes came after the words; a fold's line names each notice it holds. Each of
 * those re-read the text on every stream frame of every open chat. This counts the
 * parses across passes, and keeps the walk from calling the parsers directly again.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const counts = vi.hoisted(() => ({ readTurnMarker: 0, parseSessionEnvelopes: 0 }))

vi.mock('@/utils/turn-end-marker', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../web/src/utils/turn-end-marker')>()
  return { ...real, readTurnMarker: (...a: Parameters<typeof real.readTurnMarker>) => { counts.readTurnMarker++; return real.readTurnMarker(...a) } }
})
vi.mock('../../src/lib/history-session-envelope', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/history-session-envelope')>()
  return { ...real, parseSessionEnvelopes: (...a: Parameters<typeof real.parseSessionEnvelopes>) => { counts.parseSessionEnvelopes++; return real.parseSessionEnvelopes(...a) } }
})

let turnWordsOf: typeof import('../../web/src/components/sessions/turn-words').turnWordsOf
let riders: typeof import('../../src/lib/history-walnut-riders') & typeof import('../../web/src/components/sessions/row-riders')
let marker: typeof import('../../web/src/utils/turn-end-marker')
let stripQuestionTag: typeof import('../../web/src/utils/question-tag').stripQuestionTag
let kit: ReturnType<typeof import('../../src/core/peers/envelope-kit').createEnvelopeKit>

beforeAll(async () => {
  ;({ turnWordsOf } = await import('../../web/src/components/sessions/turn-words'))
  riders = { ...(await import('../../src/lib/history-walnut-riders')), ...(await import('../../web/src/components/sessions/row-riders')) }
  marker = await import('../../web/src/utils/turn-end-marker')
  ;({ stripQuestionTag } = await import('../../web/src/utils/question-tag'))
  kit = (await import('../../src/core/peers/envelope-kit')).createEnvelopeKit()
})

describe('a row\'s words once the tags are off', () => {
  it('reads as the turn-end marker does, for every shape', () => {
    const shapes = ['Done: the build is green.', marker.NO_ACTION_TAG, `[Q2] ${marker.NO_ACTION_TAG}`, `Here it is.\n\n${marker.NO_ACTION_TAG}`, '', '   ', '[Q3] An answer.']
    for (const text of shapes) {
      const read = marker.readTurnMarker(stripQuestionTag(text))
      const want = read.text.trim() ? 'words' : read.noAction ? 'ack' : 'none'
      expect(turnWordsOf({ text }), JSON.stringify(text)).toBe(want)
    }
    expect(turnWordsOf({})).toBe('none')
  })

  it('reads each row once, however many passes ask, and again when its text changes', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ text: i % 5 === 0 ? marker.NO_ACTION_TAG : `Row ${i}: checked the logs.` }))
    counts.readTurnMarker = 0
    for (let pass = 0; pass < 25; pass++) for (const r of rows) turnWordsOf(r)
    expect(counts.readTurnMarker).toBe(rows.length)
    rows[1]!.text = marker.NO_ACTION_TAG
    expect(turnWordsOf(rows[1]!)).toBe('ack')
    expect(counts.readTurnMarker).toBe(rows.length + 1)
  })
})

describe('the Walnut notes after a person\'s words', () => {
  it('are what splitRiders says, read once per text', () => {
    const notice = (n: number) => kit.buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'stopped', note: `n${n}` }, body: `Stopped ${n}.` })
    const rows = Array.from({ length: 20 }, (_, i) => `Words of row ${i}.\n\n${notice(i)}`)
    for (const t of rows) expect(riders.trailingRidersOf(t).map((r) => r.raw)).toEqual(riders.splitRiders(t)?.trailing.map((r) => r.raw))
    const lead = `${notice(99)}\n\nThe words after it.`
    expect(riders.leadingRidersOf(lead)).toEqual(riders.splitLeadingRiders(lead))
    expect(riders.leadingRidersOf('No notes.')).toBeNull()
    expect(riders.trailingRidersOf('Plain words.')).toEqual([])
    // Fresh texts: the first pass parses them (the count is live), the 24 after it do not.
    const fresh = rows.map((t) => t.replace('Words of row', 'Words in row'))
    counts.parseSessionEnvelopes = 0
    for (const t of fresh) riders.trailingRidersOf(t)
    const first = counts.parseSessionEnvelopes
    expect(first).toBeGreaterThan(0)
    for (let pass = 1; pass < 25; pass++) for (const t of fresh) riders.trailingRidersOf(t)
    expect(counts.parseSessionEnvelopes).toBe(first)
  })
})

describe('the history walk', () => {
  it('asks the remembered readers, never the parsers, of its rows', () => {
    const src = readFileSync(join(import.meta.dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    // readTurnMarker(...) and the rider splits on a row's text parse it again on every pass:
    // turnWordsOf (turn-words.ts), leadingRidersOf and trailingRidersOf (row-riders.ts)
    // remember it.
    expect(src.match(/\b(readTurnMarker|splitRiders|splitLeadingRiders|splitTrailingRiders)\(/g) ?? []).toEqual([])
  })
})
