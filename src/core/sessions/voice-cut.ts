/**
 * Where a spoken answer was cut (voice mode on the web and the phone). The person can stop the
 * reading of a session's answer by talking over it or by a tap; until 2026-12-20 the session never
 * learned that, so its next answer assumed they had heard all of it (the user: the AI should know
 * where he interrupted).
 *
 * The client says what was read aloud before the cut (POST /api/v1/sessions/:id/voice/cut), this
 * store keeps the newest cut of each session, and the `voice-interrupted` hint (hints/hint-registry.ts)
 * rides the session's next message, once for a cut. The store lives in memory: a send follows its
 * cut within seconds, and a restart in between loses only the note, never the message.
 */
import crypto from 'node:crypto'

export interface VoiceCut {
  /** What the hint compares (hint-schedule.ts `on_change`): a new cut is a new id. */
  id: string
  /** The end of what was heard before the cut; empty when nothing was. */
  heard: string
  /** How the words that were not begun start, when the client names any. */
  unheard?: string
  at: number
}

/** The longest `heard` a client may send (the route refuses a longer one). */
export const VOICE_CUT_HEARD_MAX = 4000
/** How much of its end the session is told. */
export const VOICE_CUT_TAIL = 300
/** How much of the start of words that were not begun. */
export const VOICE_UNHEARD_START = 150
/** A cut older than this is no news: the person's next message was about something else by then. */
export const VOICE_CUT_KEEP_MS = 10 * 60_000
const KEEP_MAX = 500
export const VOICE_CUT_ID = /^vc-[0-9a-f]{16}$/

/**
 * Where a tail may start: after a space, or after the mark that ends a sentence or a clause.
 * Chinese has no spaces, so its full-width marks count too (full stop, exclamation and question
 * marks, semicolon, the two commas, colon).
 */
const BREAK = /[\s.!?;,:\u3002\uff01\uff1f\uff1b\uff0c\u3001\uff1a]/
/** How far into the tail a start at a boundary is looked for. */
const BREAK_WINDOW = 60

const cuts = new Map<string, VoiceCut>()

function prune(now: number): void {
  for (const [sid, c] of cuts) if (now - c.at > VOICE_CUT_KEEP_MS) cuts.delete(sid)
  while (cuts.size > KEEP_MAX) cuts.delete(cuts.keys().next().value as string)
}

/**
 * The end of what was heard, as the hint quotes it: one line, at most VOICE_CUT_TAIL characters,
 * started at a word or sentence boundary when one is near, with `...` in front when the start was
 * left out. A double quote becomes a single one, so the text cannot end the hint's own quotation.
 */
export function heardTail(heard: string): string {
  const flat = [...heard.replace(/\s+/g, ' ').trim().replace(/"/g, "'")]
  if (flat.length <= VOICE_CUT_TAIL) return flat.join('')
  let tail = flat.slice(-VOICE_CUT_TAIL)
  // The cut fell inside a word: start after the next boundary, when one is close.
  if (!BREAK.test(flat[flat.length - VOICE_CUT_TAIL - 1]!)) {
    const at = tail.slice(0, BREAK_WINDOW).findIndex((ch) => BREAK.test(ch))
    if (at >= 0) tail = tail.slice(at + 1)
  }
  return `... ${tail.join('').trim()}`
}

/** How words nobody heard are quoted: enough of their start to know them by, one line with no double quote. */
function unheardStart(words: string): string {
  const flat = [...words.slice(0, 2000).replace(/\s+/g, ' ').trim().replace(/"/g, "'")]
  return flat.length <= VOICE_UNHEARD_START ? flat.join('') : `${flat.slice(0, VOICE_UNHEARD_START).join('').trim()} ...`
}

/**
 * The reading of this session's answer was cut, and `heard` is what was read before that. A newer
 * cut replaces the older one. `id`: the id another server already holds this cut under (the
 * companion notes a cut it also carries to the Mac, web/v1-forward/proxy.ts), so both tell it as one.
 * `unheard`: an answer that was not begun when they went on talking, as the client names it.
 */
export function noteVoiceCut(sessionId: string, heard: string, now = Date.now(), id?: string, unheard?: unknown): VoiceCut {
  const cut: VoiceCut = {
    id: id && VOICE_CUT_ID.test(id) ? id : `vc-${crypto.randomBytes(8).toString('hex')}`,
    heard: heardTail(heard),
    ...(typeof unheard === 'string' && unheard.trim() ? { unheard: unheardStart(unheard) } : {}),
    at: now,
  }
  // Deleted first, so the newest cut is the last one the bound drops.
  cuts.delete(sessionId)
  cuts.set(sessionId, cut)
  prune(now)
  return cut
}

/** The cut this session has not been told yet, or null (none, told, or too old to matter). */
export function pendingVoiceCut(sessionId: string | undefined, now = Date.now()): VoiceCut | null {
  if (!sessionId) return null
  const c = cuts.get(sessionId)
  if (!c || now - c.at > VOICE_CUT_KEEP_MS) return null
  return c
}

/** The session was told this cut (the send that carried it is queued): it is not kept for another message. */
export function settleVoiceCut(sessionId: string, id: string): void {
  if (cuts.get(sessionId)?.id === id) cuts.delete(sessionId)
}

/**
 * The hint's words. `heard` and `unheard` came from a client: each is one line with no double quote,
 * and the block that carries it escapes every hint tag in its body (hint-format.ts renderHintBlock),
 * so it can neither end the quotation nor close or forge a Walnut block.
 */
export function voiceCutText(cut: Pick<VoiceCut, 'heard' | 'unheard'>): string {
  // The words themselves, not "your last spoken answer": on 2026-12-29 a session had said something else since, took
  // that for it, and their question was never answered aloud.
  if (cut.unheard) {
    const upTo = cut.heard ? `heard your spoken words only up to: "${cut.heard}", and ` : ''
    return `the user ${upTo}did not hear these words of yours: "${cut.unheard}". If they answer a question the user still has, say them again, briefly.`
  }
  if (!cut.heard) return 'the user cut your last spoken answer short before hearing any of it.'
  return `the user cut your last spoken answer short. Of that answer (your own words, as they were read aloud) they heard only up to: "${cut.heard}". They did not hear what came after it, so do not assume they know it.`
}

/** Tests only. */
export function _resetVoiceCutsForTesting(): void {
  cuts.clear()
}
