/**
 * The message that started a session shows at the chat's top, whoever sent it
 * (web/src/components/sessions/opening-message.ts, fold-rows.ts `opening`).
 * 2026-12-22, the user, of a chat that opened on "Worked for 36s · Received 1 message": "why the
 * initial messgae is not here?" Every kind of envelope a session can receive is a case here, so a
 * new kind that folds away as a session's first message fails; one received later still folds.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { openingRowIndex, openingSegment } from '../../web/src/components/sessions/opening-message'
import { joinsQuiet, MSG_KIND_ROLE, placeRead } from '../../web/src/components/sessions/fold-rows'
import { shapeTurns } from '../../web/src/utils/turn-shape'
import { isHistorySentRow, isHistoryUserTurn } from '../../src/lib/history-turn-window'
import { parseSessionEnvelopes } from '../../src/lib/history-session-envelope'

const env = (kind: string, body = 'words') => `<walnut-message kind="${kind}" from="Lead [abcd1234]" title="T">\n${body}\n</walnut-message>`
const KINDS = ['peer-note', 'reply', 'trigger', 'notification'] as const
const user = (text: string) => ({ role: 'user', text })
const said = (text: string) => ({ role: 'assistant', text })
const start = { fromStart: true }

describe('openingRowIndex', () => {
  it.each(KINDS)('a session a %s started opens on it', (kind) => {
    expect(openingRowIndex([user(env(kind)), said('ok')], start)).toBe(0)
  })
  it('Claude Code\'s own cross-session message too', () => {
    expect(openingRowIndex([user('<cross-session-message from="uds:x">\nhello\n</cross-session-message>'), said('ok')], start)).toBe(0)
  })
  it('lines the runtime or the CLI put in before it do not hide it', () => {
    const rows = [{ role: 'system', text: 'Retrying', systemVariant: 'info' }, { role: 'user', text: 'hook context', injected: true }, user(env('peer-note'))]
    expect(openingRowIndex(rows, start)).toBe(2)
  })
  it('a session a person started has none, and a message received later is never one', () => {
    expect(openingRowIndex([user('please look'), said('ok'), user(env('peer-note'))], start)).toBe(-1)
  })
  it('none when the rows do not reach the start, or a compaction rewrote it', () => {
    expect(openingRowIndex([user(env('peer-note'))], { fromStart: false })).toBe(-1)
    expect(openingRowIndex([{ role: 'system', text: 'Context compacted', systemVariant: 'compact' }, user(env('peer-note'))], start)).toBe(-1)
    // A compaction after the start leaves the first message where it was.
    expect(openingRowIndex([user(env('peer-note')), said('ok'), { role: 'system', text: 'Context compacted', systemVariant: 'compact' }], start)).toBe(0)
  })
  it('none when a reply comes before it: the message that began it is missing', () => {
    expect(openingRowIndex([said('an answer'), user(env('peer-note'))], start)).toBe(-1)
  })
  it('none for an empty chat', () => { expect(openingRowIndex([], start)).toBe(-1) })
})

describe('openingSegment', () => {
  const at = (text: string) => openingSegment(parseSessionEnvelopes(text)!)
  it('the message among the notices delivered with it, else the first notice', () => {
    expect(at(env('peer-note'))).toBe(0)
    const mixed = parseSessionEnvelopes(`${env('notification')}\n\n${env('peer-note')}`)!
    const pick = mixed[openingSegment(mixed)]!
    expect(pick.kind === 'envelope' && pick.envelope.kind).toBe('peer-note')
    expect(at(env('notification'))).toBe(0)
    expect(at(`${env('app-state')}\n\n${env('notification')}`)).not.toBe(0)
  })
})

describe('the fold rule', () => {
  /** Which rows of a chat fold, placed as the timeline places them. */
  const folds = (messages: { role: string; text: string }[], streaming = false) => {
    const opening = openingRowIndex(messages, start)
    const turns = shapeTurns(messages as never, { isSent: isHistorySentRow as never, isPerson: isHistoryUserTurn as never, isCleanNoAction: () => false, streaming })
    return messages.map((m, g) => {
      const received = m.role === 'user' && !isHistoryUserTurn(m)
      return joinsQuiet(placeRead(turns.find((t) => g >= Math.max(t.start, 0) && g < t.end), g, {
        role: MSG_KIND_ROLE[g === opening ? 'opening' : received ? 'received' : 'other'],
        opening: g === opening, labelled: false, narration: false, forcedOpen: false, liveBeforeEnd: false,
      }))
    })
  }
  it.each(KINDS)('a %s that started the session never folds; the same one later does', (kind) => {
    const rows = [user(env(kind)), said('first answer'), user(env(kind, 'later')), said('second answer')]
    expect(folds(rows)).toEqual([false, false, true, false])
    expect(folds(rows, true)[0]).toBe(false)
  })
})

it('every surface that draws the first message knows it (saved row, live tail, a send on its way, the pinned card)', () => {
  const src = readFileSync(new URL('../../web/src/components/sessions/SessionChatHistory.tsx', import.meta.url), 'utf8')
  expect(src).toContain("if (part.globalIndex === openingIndex) return 'opening';")
  expect(src).toMatch(/const isInbound = .*!isOpeningPart\(part\)/)
  expect(src).toContain('&& m.queueId !== openingQueueId')
  // A read that failed, or a chat that goes on from an earlier session, names no first message.
  expect(src).toMatch(/const historyFromStart = .*!olderUnavailable;/)
  expect(src).toMatch(/const heldFromStart = historyFromStart && chatEarlier\.length === 0;/)
  expect(src).toContain('historyComplete && !error && !stale && !messages.some(isHistorySentRow)')
  expect(src).toContain('<SessionEnvelopeSegments segments={initialEnvelopes} opening />')
})

describe('the first message a full read carries (capInitialText)', () => {
  it('cut to its cap, a message from another task is still read as its card', async () => {
    const { capInitialText } = await import('../../src/web/routes/sessions')
    const long = env('peer-note', 'word '.repeat(5000))
    const cut = capInitialText(long)
    expect(cut.length).toBeLessThan(10_100)
    const segments = parseSessionEnvelopes(cut)!
    expect(segments).toHaveLength(1)
    expect(segments[0]!.kind).toBe('envelope')
    const native = parseSessionEnvelopes(capInitialText(`<cross-session-message from="uds:x">\n${'word '.repeat(5000)}\n</cross-session-message>`))!
    expect(native.map((s) => s.kind)).toEqual(['envelope'])
    // Cut inside the closing tag, it is closed once and whole.
    for (let off = 1; off < 20; off++) expect(parseSessionEnvelopes(capInitialText(`${long} tail`, long.length - off))!.map((s) => s.kind), `${off}`).toEqual(['envelope'])
    // Any other text is cut as before, and one under the cap is untouched.
    expect(capInitialText('a'.repeat(20_000))).toBe(`${'a'.repeat(10_000)}\u2026`)
    expect(capInitialText('short')).toBe('short')
  })
})
