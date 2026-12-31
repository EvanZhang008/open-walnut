/**
 * Where a spoken answer was cut (voice mode on the web and the phone). The person can stop the
 * reading of a session's answer by talking over it or by a tap. The session has to be told where the
 * reading stopped: without that, its next answer assumes they heard all of it.
 *
 * The client says what was read aloud before the cut (POST /api/v1/sessions/:id/voice/cut), this
 * store keeps the newest cut of each session, and the `voice-interrupted` hint (hints/hint-registry.ts)
 * rides the session's next message, once for a cut. The store lives in memory: a send follows its
 * cut within seconds, and a restart in between loses only the note, never the message.
 */
import crypto from 'node:crypto'
import { renderHintBlock } from '../hints/hint-format.js'
import { trailingVoiceBlockAt } from './voice-reply.js'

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
  // The words themselves, not "your last spoken answer": a session that has said something else since would take
  // that for it, and the user's question would never be answered aloud.
  if (cut.unheard) {
    const upTo = cut.heard ? `heard your spoken words only up to: "${cut.heard}", and ` : ''
    return `the user ${upTo}did not hear these words of yours: "${cut.unheard}". If they answer a question the user still has, say them again, briefly; a text to read out, whole.${cut.heard ? ' Asked to go on with what they heard, read on from the sentence it stops in.' : ''}`
  }
  if (!cut.heard) return 'the user cut your last spoken answer short before hearing any of it.'
  return `the user cut your last spoken answer short. Of the words read aloud they heard only up to: "${cut.heard}". The rest they do not know yet. Asked to go on, read on from the sentence those words stop in.`
}

/**
 * `text` with the cut told in it, for a send no hint pipeline prepares (the companion's own to the host that runs the
 * session, session-channel/companion-host-ops.ts sendViaHost): before voice mode's block, which stays last. A slash
 * command stays byte-exact.
 */
export function withVoiceCut(text: string, cut: Pick<VoiceCut, 'heard' | 'unheard'> | null): string {
  if (!cut || !tellsCut(text)) return text
  const block = renderHintBlock('voice-interrupted', voiceCutText(cut))
  const at = trailingVoiceBlockAt(text)
  return at < 0 ? `${text}\n\n${block}` : `${text.slice(0, at)}${block}\n${text.slice(at)}`
}

/** Whether a message with these words tells a cut: a slash command goes byte-exact, so the cut waits for the next one. */
const tellsCut = (text: string): boolean => !text.trimStart().startsWith('/')

/** The cut each message of this box was first sent with (null: none), by session and message id. */
const rode = new Map<string, VoiceCut | null>()
/** The cuts this box told a session itself, and when: a server that holds one of them too is told so. */
const toldHere = new Map<string, { sessionId: string; at: number }>()

/**
 * The cut the message `messageId` tells. A retry tells the one its first try did, whatever was cut since: the server
 * that took the first try answers the retry and drops its words, and a newer cut would go with them.
 */
export function cutRiding(sessionId: string, messageId: string, now = Date.now()): VoiceCut | null {
  const key = `${sessionId}\u0000${messageId}`
  const first = rode.get(key)
  if (first !== undefined) return first
  const cut = pendingVoiceCut(sessionId, now)
  rode.set(key, cut)
  while (rode.size > KEEP_MAX) rode.delete(rode.keys().next().value as string)
  return cut
}

/** `text` was taken with `cut` told in it by this box: neither it nor the leader, which may hold the cut too, tells it again. */
export function cutToldHere(sessionId: string, cut: VoiceCut | null, text: string, now = Date.now()): void {
  if (!cut || !tellsCut(text)) return
  settleVoiceCut(sessionId, cut.id)
  toldHere.set(cut.id, { sessionId, at: now })
  for (const [id, t] of toldHere) if (now - t.at > VOICE_CUT_KEEP_MS || toldHere.size > KEEP_MAX) toldHere.delete(id)
}

/** The leader took the message `messageId` and tells its cut: this box does not, when the leader sleeps later. */
export function cutToldByLeader(sessionId: string, messageId: string, text: string): void {
  const cut = cutRiding(sessionId, messageId)
  if (cut && tellsCut(text)) settleVoiceCut(sessionId, cut.id)
}

/** What a message on its way to the leader says of this session's cuts: the one it tells, and those told without it. */
export function voiceCutWire(sessionId: string, messageId: string): { voiceCut?: { cut?: VoiceCut; told?: string[] } } {
  const cut = cutRiding(sessionId, messageId)
  const told = [...toldHere].filter(([, t]) => t.sessionId === sessionId).map(([id]) => id)
  return cut || told.length ? { voiceCut: { ...(cut ? { cut } : {}), ...(told.length ? { told } : {}) } } : {}
}

/** The leader's end of voiceCutWire, before it words the message. A later cut it heard of itself stays. */
export function takeVoiceCutWire(sessionId: string, wire: unknown): void {
  const { cut, told } = (wire && typeof wire === 'object' ? wire : {}) as { cut?: Partial<Record<keyof VoiceCut, unknown>>; told?: unknown }
  if (Array.isArray(told)) for (const id of told.slice(0, KEEP_MAX)) if (typeof id === 'string') settleVoiceCut(sessionId, id)
  if (!cut || typeof cut.heard !== 'string' || cut.heard.length > VOICE_CUT_HEARD_MAX || typeof cut.id !== 'string' || !VOICE_CUT_ID.test(cut.id)) return
  const at = typeof cut.at === 'number' ? Math.min(cut.at, Date.now()) : 0
  const held = pendingVoiceCut(sessionId)
  if (held && held.at >= at) return
  noteVoiceCut(sessionId, cut.heard, Date.now(), cut.id, cut.unheard)
}

/** Tests only. */
export function _resetVoiceCutsForTesting(): void {
  cuts.clear()
  rode.clear()
  toldHere.clear()
}
