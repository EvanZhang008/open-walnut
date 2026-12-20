/**
 * A transcript row that holds Walnut's notices or another session's mail beside the person's own
 * words (the CLI joins what is pending into one user line; transcript-sent-by.ts personTextOf) read
 * as two rows: the rest first, an agent's, then his words alone, the person's. So every row an agent
 * reads with `sentBy: "person"` holds only what he typed (2026-12-17 audit: 47 task_history rows
 * read sentBy person while their text opened with a notification Walnut folded onto his message; a
 * reader of the row's text rather than its personText took Walnut's words for his, and his words are
 * what a go-ahead stands on).
 *
 * The rest is rebuilt from the row's parts, never by cutting his words out of the text (the same
 * words can sit inside a notice): what typedUserText peels off (Walnut's notes in front, the riders
 * after), then each envelope whole. Idempotent: a split row carries no personText. Every reader that
 * hands transcript rows to an agent passes them through here (tests/ops/his-rows-own.test.ts).
 */
import { splitLeadingBanners, typedUserText } from '../../lib/history-injected-banner.js'
import { splitRiders } from '../../lib/history-walnut-riders.js'
import { parseSessionEnvelopes } from '../../lib/history-session-envelope.js'
import { personTextOf } from './transcript-sent-by.js'

type Row = Record<string, unknown>

/** The fields that hold the whole line, his words with the rest: on neither half (`added` is Walnut's, the rest's). */
const WHOLE_LINE_KEYS = ['personText', 'textWithoutContext'] as const

/**
 * The one split of a user line into his words and the rest (Walnut's riders, banners and envelopes),
 * for every reader that hands a line on as the person's (tests/core/sessions/mixed-line-one-split-ratchet.test.ts).
 * His part is personTextOf's; with nothing beside his words, the whole line is his.
 */
export function splitHisLine(text: string): { his: string; rest: string } {
  const own = personTextOf(text)
  if (own !== undefined) return { his: own.trim(), rest: restOf(text) }
  // personTextOf has no part for a line that is his whole, and for one with no typed words at all.
  const typed = typedUserText(text).trim()
  const segments = typed ? parseSessionEnvelopes(typed) : null
  if (!typed || (segments && !segments.some((s) => s.kind === 'text' && s.text.trim()))) return { his: '', rest: text.trim() }
  return { his: text.trim(), rest: '' }
}

/**
 * Rows read as the person's (`sentBy: "person"`) with his words alone: the rest of each line goes
 * before it as a row of its own, Walnut's (`sentBy: "agent"`). For readers of queued or owed lines.
 */
export function personLinesOwn<R extends { text: string; sentBy?: string }>(rows: readonly R[]): R[] {
  return rows.flatMap((r) => {
    if (r.sentBy !== 'person') return [r]
    const { his, rest } = splitHisLine(r.text)
    const theirs = rest ? [{ ...r, sentBy: 'agent', text: rest } as R] : []
    return his ? [...theirs, { ...r, text: his }] : theirs
  })
}

/** Transcript rows (the projection's: personText set) with every row read as his holding his words alone. */
export function hisRowsOwn<R extends Row>(rows: R[]): R[] {
  if (!rows.some(mixedRow)) return rows
  return rows.flatMap((r) => {
    if (!mixedRow(r)) return [r]
    const own = (r.personText as string).trim()
    const rest = restOf(r.text as string)
    const his: Row = { ...r, text: own }
    for (const k of [...WHOLE_LINE_KEYS, 'added']) delete his[k]
    if (!rest) return [his as R]
    const theirs: Row = { ...r, sentBy: 'agent', text: rest }
    // Which app sent it is his half's (sessions/sent-from.ts): the rest is Walnut's.
    for (const k of [...WHOLE_LINE_KEYS, 'sentFrom']) delete theirs[k]
    return [theirs as R, his as R]
  })
}

/**
 * Everything of the line but his words, each part as typedUserText finds it: Walnut's riders in
 * front, its banners, each envelope among his words whole, the riders after. Never a search for his
 * words in the text: they can sit inside a notice too.
 */
function restOf(text: string): string {
  const riders = splitRiders(text)
  const body = (riders ? riders.body : text).trimEnd()
  // The banners come off the front of the body (splitLeadingBanners): what is left is its tail.
  const typed = (splitLeadingBanners(body)?.body ?? body).trim()
  const front = typed ? body.slice(0, body.length - typed.length) : body
  const envelopes = parseSessionEnvelopes(typed)?.flatMap((s) => (s.kind === 'envelope' ? [s.envelope.raw] : [])) ?? []
  return [...(riders?.riders ?? []).map((e) => e.raw), front, ...envelopes, ...(riders?.trailing ?? []).map((e) => e.raw)]
    .map((p) => p.trim()).filter(Boolean).join('\n\n')
}

/** A person's row that also holds what is not his (its personText is his part). */
function mixedRow(r: Row): boolean {
  return r.role === 'user' && r.sentBy === 'person' && typeof r.personText === 'string' && r.personText.trim() !== ''
    && typeof r.text === 'string' && r.text.trim() !== r.personText.trim()
}
