/**
 * A thread card's head with the experiment threads_reply_is_card on (web/src/components/org/thread-reply-card-model.ts):
 * the grey latest line is `latest` unless it is older than the description, else the description's
 * first sentence cut at 60 width units (the server's counter, src/lib/thread-latest.ts); You asked
 * is his first message. The description the card shows is cardView's (`{ reply: true }`), whole.
 */
import { describe, expect, it } from 'vitest'
import { earlierNote, firstAsk, latestLine, openCardLatest, widthUnits } from '../../web/src/components/org/thread-reply-card-model'
import { cardView } from '../../src/core/org/thread-view'
import { EARLIER_LABEL, replyKeyOf } from '../../src/core/org/thread-reply-view'

const at = (min: number) => new Date(Date.UTC(2026, 10, 30, 9, min)).toISOString()
const TABLE = 'Two cases remain.\n\n| Case | State |\n| --- | --- |\n| Gate | open |\n| Path | shut |\n\nThe gate one waits on the review.'

function thread(extra: Record<string, unknown> = {}, answer?: { text: string; at: string }) {
  return {
    id: 'th-1', title: 'Garden gate', state: 'answered', createdAt: at(0), updatedAt: at(5),
    messages: [{ id: 'tm-1', at: at(1), text: 'Which  cases\nare left?', via: 'chat' as const, ...(answer ? { answer } : {}) }],
    ...extra,
  }
}

describe('the grey latest line', () => {
  const d = { text: 'The gate one waits on the review. The path is shut.', at: at(5) }
  it('is latest while it is not older than the description', () => {
    expect(latestLine({ latest: 'Result: one waits on review', latest_at: at(5) }, d)).toEqual({ text: 'Result: one waits on review', from: 'latest' })
    expect(latestLine({ latest: 'No time on it' }, d)?.from).toBe('latest')
  })
  it("is the description's first sentence, cut to 60 units, when latest is missing or older", () => {
    expect(latestLine({ latest: 'Old news', latest_at: at(2) }, d)).toEqual({ text: 'The gate one waits on the review.', from: 'description' })
    const long = latestLine({}, { text: `${'word '.repeat(30)}end.` })!
    expect(long.text.endsWith('\u2026')).toBe(true)
    expect(widthUnits(long.text)).toBeLessThanOrEqual(60)
    // A wide character counts two.
    const wide = latestLine({}, { text: '\u4e2d'.repeat(40) })!
    expect(wide.text.endsWith('\u2026')).toBe(true)
    expect(widthUnits(wide.text)).toBeLessThanOrEqual(60)
    expect(latestLine({}, null)).toBeNull()
  })
  it('reads a description that starts with a table from its first line of words', () => {
    expect(latestLine({}, { text: '| Case | State |\n| --- | --- |\n| Gate | open |\n\nThe gate waits on review.' })?.text).toBe('The gate waits on review.')
  })
})

describe('the grey line on the open card', () => {
  const d = { text: 'The gate one waits on the review. The path is shut.', at: at(5) }
  it('is only a latest line of its own: no fallback above the description it would repeat', () => {
    expect(openCardLatest({ latest: 'Result: one waits on review', latest_at: at(5) }, d)).toEqual({ text: 'Result: one waits on review', from: 'latest' })
    expect(openCardLatest({}, d)).toBeNull()
    // One older than the description counts as none.
    expect(openCardLatest({ latest: 'Old news', latest_at: at(2) }, d)).toBeNull()
    // The folded row still falls back to the first sentence.
    expect(latestLine({}, d)?.text).toBe('The gate one waits on the review.')
  })
  it('while a reply is written onto the card, keeps the node\'s own line, or its room, for the stored line to take', () => {
    expect(openCardLatest({ latest: 'Old news', latest_at: at(2) }, d, { live: true })).toEqual({ text: 'Old news', from: 'latest' })
    expect(openCardLatest({}, d, { live: true })).toEqual({ text: '', from: 'room' })
    expect(openCardLatest({}, d, { live: false })).toBeNull()
  })
})

describe('You asked', () => {
  it('is his first message, its spaces folded, its time and id', () => {
    expect(firstAsk(thread())).toEqual({ id: 'tm-1', at: at(1), text: 'Which cases are left?' })
  })
  it('is absent on a thread with no message of his', () => {
    expect(firstAsk({ messages: [] })).toBeNull()
  })
})

describe('what the card reads its head from (cardView with the switch on)', () => {
  it('a turn with no line: the answer is the description, whole, with its time, and not a new answer again', () => {
    const v = cardView(thread({}, { text: TABLE, at: at(4) }), new Set(), { reply: true })
    expect(v.summary).toMatchObject({ text: TABLE, whole: true, at: at(4) })
    expect(v.unread.filter((x) => x.answer)).toEqual([])
    expect(latestLine({}, v.summary)?.text).toBe('Two cases remain.')
  })
  it('off: the stand-in line, as before', () => {
    const v = cardView(thread({}, { text: TABLE, at: at(4) }))
    expect(v.summary.whole).toBeUndefined()
    expect(v.summary.by).toBe('walnut')
  })
})

describe('the earlier note under the box', () => {
  const part = 'The hinges are ordered and come Thursday.'
  const note = 'Two gates were open on Monday.'
  // As the store writes a part over a result he has not read: `reply` its head with the note, the whole beside it, tied by the key.
  const stored = (extra: Record<string, unknown> = {}) => {
    const reply = `${part}\n\n${EARLIER_LABEL.en} ${note}`
    return thread({ reply, replyAt: at(5), replyIs: 'reply', replyWhole: part, replyEarlier: note, replyKey: replyKeyOf(reply), ...extra })
  }
  it('comes apart from the description: the box holds the part alone, the note its own head and words', () => {
    const v = cardView(stored(), new Set(), { reply: true })
    expect(v.summary).toMatchObject({ text: part, whole: true, earlier: note })
    expect(v.summary.text).not.toContain(note)
    expect(earlierNote(v.summary)).toEqual({ head: EARLIER_LABEL.en, text: note })
  })
  it('is in the description\'s language (a wide character: the Chinese head)', () => {
    expect(earlierNote({ text: '\u94f0\u94fe\u5df2\u8ba2', earlier: note })?.head).toBe(EARLIER_LABEL.zh)
  })
  it('is none once he reacted, with none kept, or with a note written beside another reply', () => {
    expect(earlierNote(cardView(stored({ reactedAt: at(6) }), new Set(), { reply: true }).summary)).toBeNull()
    expect(earlierNote({ text: part })).toBeNull()
    expect(earlierNote({ text: part, earlier: '  ' })).toBeNull()
    expect(earlierNote(null)).toBeNull()
    expect(cardView(stored({ replyKey: 'deadbeef' }), new Set(), { reply: true }).summary.earlier).toBeUndefined()
  })
  it('with the switch off the card is the reply as before, the note inside it once', () => {
    const v = cardView(stored())
    expect(v.summary.whole).toBeUndefined()
    expect(v.summary.earlier).toBeUndefined()
    expect(v.summary.text?.split(note).length).toBe(2)
  })
})
