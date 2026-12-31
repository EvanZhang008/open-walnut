/**
 * The correction list learns from the user's own edits: when a message the user
 * sends is a dictation they fixed by hand (a misheard "taipu" replaced with
 * "typo"), the changed span is a mishearing of the term they typed.
 * Each dictation's text is held here for WINDOW_MS (noteDictation, called where a
 * transcript lands: the voice archive and web dictation). A person's send that
 * names the recording it was dictated in (dictation-ids.ts), keeps most of it
 * (MIN_SHARE of its tokens in place) and changes at most MAX_PAIRS short spans
 * yields those pairs; the dictation is then used up. One of them sent as it was
 * heard: the others were spoken again, no mishearing. A phone's send from an app
 * that names none is read against every take that phone made since its last send
 * there (phoneTakesFor), for learning alone; any other send that names none
 * teaches nothing: which take it came from would be a guess by its words.
 * One edit never says whether a word was misheard or the person changed their
 * mind, and no word list can tell: a pair is only counted, and it is used once
 * the same change was made on SIGHTING_DAYS different days. It is then written
 * into config stt_corrections, where the user sees and edits it and whose terms
 * the speech context carries (user-terms.ts; the text itself is never rewritten),
 * only on the leader, whose config the followers copy.
 */

import { join } from 'node:path'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { log } from '../../logging/index.js'
import { BoundedCache } from '../../lib/bounded-cache.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { dictationOf, type SentDictation } from './dictation-ids.js'

const WINDOW_MS = 15 * 60_000
const MAX_HELD = 20
const MAX_TOKENS = 800
const MIN_SHARE = 0.6
const MAX_PAIRS = 3
/** Characters of a span kept as a term or a mishearing: a longer one is a rewritten sentence, no entry of a vocabulary. */
const MAX_SPAN = 40
const SIGHTING_DAYS = 2
const MAX_LEARNED = 500
const SEEN_IDS = 200

export interface EditPair { heard: string; term: string }
interface Learned { term: string; heard: string; count: number; at: string; days?: string[] }

/** Which recording a dictation came from (Voice Accuracy pairs the sent text with it). */
export interface DictationSource { kind: 'recording' | 'archive'; id: string }

const held: { text: string; at: number; source?: DictationSource; surface?: string }[] = []
const seenIds: string[] = []

/** A transcript the user may now send on, made at `at`; `surface`: the box of the app it was said into, where the app told it. */
export function noteDictation(text: string, at = Date.now(), source?: DictationSource, surface?: string): void {
  if (!text || !Number.isFinite(at) || Date.now() - at > WINDOW_MS) return
  const i = held.findIndex((d) => d.text === text)
  // The same take noted twice (live finish, then the archive): the one that names its recording stays.
  if (i >= 0) {
    const [prev] = held.splice(i, 1)
    source ??= prev!.source
    surface ??= prev!.surface
  }
  held.push({ text, at, ...(source ? { source } : {}), ...(surface ? { surface } : {}) })
  held.sort((a, b) => a.at - b.at)
  while (held.length > MAX_HELD) held.shift()
}

interface Token { text: string; from: number; to: number }

/** English words and digits as one token each, every other letter on its own; spaces and punctuation are not tokens. */
function tokens(s: string): Token[] {
  const out: Token[] = []
  for (const m of s.matchAll(/[A-Za-z0-9][A-Za-z0-9'.+-]*[A-Za-z0-9]|[A-Za-z0-9]|[^\s\p{P}\p{S}]/gu)) {
    out.push({ text: m[0].toLowerCase(), from: m.index!, to: m.index! + m[0].length })
  }
  return out
}

/**
 * The longest-common-subsequence table of two token lists, or null when they
 * share less than MIN_SHARE of the longer one (the send is not that dictation).
 */
function commonTable(a: Token[], b: Token[]): Uint16Array[] | null {
  if (!a.length || !b.length || a.length > MAX_TOKENS || b.length > MAX_TOKENS) return null
  // The common part can be no longer than the shorter text: skip the table when that already fails.
  if (Math.min(a.length, b.length) < MIN_SHARE * Math.max(a.length, b.length)) return null
  const dp: Uint16Array[] = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i]![j] = a[i]!.text === b[j]!.text ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  return dp[0]![0]! < MIN_SHARE * Math.max(a.length, b.length) ? null : dp
}

/** Words typed before or after a dictation beyond this many: the send holds more than that dictation. */
const MAX_ADDED_AT_ENDS = 1

/**
 * How a sent text stands to the one dictation it came from: `similarity`, the common tokens over the
 * longer text's (0 when they share less than MIN_SHARE), and `extra` when words were added before the
 * first word it kept or after the last one (a typed "Please check:" in front, another take's text
 * after it). Words added between kept ones are corrections, not extra.
 */
export function sentAgainstDictation(dictated: string, sent: string): { similarity: number; extra: boolean } {
  const a = tokens(dictated)
  const b = tokens(sent)
  const dp = commonTable(a, b)
  if (!dp) return { similarity: 0, extra: true }
  // Walk the common subsequence; note where its first and last matches sit in each text. It starts
  // in the send as late as a whole common part still can, so a typed prefix that holds one of the
  // dictation's words ("In the end, the build...") is still a prefix, not a middle insertion.
  let i = 0
  let j = 0
  while (j + 1 < b.length && dp[0]![j + 1]! === dp[0]![0]!) j++
  let first: [number, number] | null = null
  let last: [number, number] = [0, 0]
  while (i < a.length && j < b.length) {
    if (a[i]!.text === b[j]!.text) { first ??= [i, j]; last = [i + 1, j + 1]; i++; j++ }
    else if (dp[i]![j + 1]! >= dp[i + 1]![j]!) j++
    else i++
  }
  if (!first) return { similarity: 0, extra: true }
  // Words the send has at an end beyond those it replaced there.
  const lead = first[1] - first[0]
  const tail = (b.length - last[1]) - (a.length - last[0])
  return { similarity: dp[0]![0]! / Math.max(a.length, b.length), extra: lead > MAX_ADDED_AT_ENDS || tail > MAX_ADDED_AT_ENDS }
}

/** The spans a send changed in a dictation, when the send is that dictation edited by hand. */
export function editPairs(dictated: string, sent: string): EditPair[] | null {
  const a = tokens(dictated)
  const b = tokens(sent)
  // Longest common subsequence, then the runs between its matches.
  const dp = commonTable(a, b)
  if (!dp) return null
  const runs: { a: Token[]; b: Token[] }[] = []
  let run: { a: Token[]; b: Token[] } = { a: [], b: [] }
  let i = 0
  let j = 0
  const close = () => { if (run.a.length || run.b.length) runs.push(run); run = { a: [], b: [] } }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i]!.text === b[j]!.text) { close(); i++; j++ }
    else if (j < b.length && (i >= a.length || dp[i]![j + 1]! >= dp[i + 1]![j]!)) run.b.push(b[j++]!)
    else run.a.push(a[i++]!)
  }
  close()
  const pairs: EditPair[] = []
  for (const r of runs) {
    if (!r.a.length || !r.b.length) continue // an added or a dropped word is not a mishearing
    const heard = dictated.slice(r.a[0]!.from, r.a[r.a.length - 1]!.to).trim()
    const term = sent.slice(r.b[0]!.from, r.b[r.b.length - 1]!.to).trim()
    if (term.length > MAX_SPAN || heard.length > MAX_SPAN) continue
    if (heard.replace(/\s+/g, '').toLowerCase() === term.replace(/\s+/g, '').toLowerCase()) continue
    pairs.push({ heard, term })
  }
  return pairs.length <= MAX_PAIRS ? pairs : null
}

// The store is machine-local (local/ is never synced): each server learns from its own sends.
let learned: Learned[] | null = null
let loading: Promise<Learned[]> | null = null
let unreadable = false
let writing: Promise<void> = Promise.resolve()

async function storePath(): Promise<string> {
  const { WALNUT_HOME } = await import('../../constants.js')
  return join(WALNUT_HOME, 'local', 'stt-learned-corrections.json')
}

function load(): Promise<Learned[]> {
  if (learned) return Promise.resolve(learned)
  loading ??= (async () => {
    let raw: string | null = null
    try { raw = await readFile(await storePath(), 'utf8') } catch { /* none yet */ }
    let pairs: Learned[] = []
    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as { pairs?: Learned[] }
        pairs = Array.isArray(parsed.pairs) ? parsed.pairs.filter((p) => typeof p?.term === 'string' && typeof p?.heard === 'string') : []
      } catch {
        unreadable = true // kept as it is: never overwritten with an empty list
        log.stt.warn('learned corrections: the store does not parse, learning is off until it is fixed or removed')
      }
    }
    learned = pairs
    return pairs
  })().finally(() => { loading = null })
  return loading
}

/** Writes one after another, so two learns never race on the file. */
function save(pairs: Learned[]): Promise<void> {
  if (unreadable) return Promise.resolve()
  const snapshot = JSON.stringify({ version: 1, pairs }, null, 2)
  writing = writing.then(async () => {
    const path = await storePath()
    await mkdir(join(path, '..'), { recursive: true })
    const tmp = `${path}.tmp`
    await writeFile(tmp, snapshot)
    await rename(tmp, path)
  }).catch((err) => log.stt.warn(`learned corrections not saved: ${err instanceof Error ? err.message : String(err)}`))
  return writing
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The recent dictation whose text a person's send is, letter for letter: how one that names no recording finds its take. */
export function sentDictation(sent: string, now = Date.now(), from: readonly (typeof held)[number][] = held): { text: string; source?: DictationSource } | null {
  const words = sent.trim()
  return (words && from.filter((d) => now - d.at <= WINDOW_MS && d.text.trim() === words).at(-1)) || null
}

/** The last send of the phone into each session, for the takes made since. */
const lastPhoneSend = new BoundedCache<number>(200)

/**
 * The takes a phone's send that names none may hold: every one the phone made since its last send into that
 * session, but for one said into another session's box (`surface`: `session:<id>`, ios FilePreviewDock.swift).
 */
export function phoneTakesFor(sessionId: string, now = Date.now()): string[] {
  const since = lastPhoneSend.get(sessionId) ?? 0
  return held.filter((d) => d.source?.kind === 'archive' && d.at > since && now - d.at <= WINDOW_MS
    && (!d.surface?.startsWith('session:') || d.surface === `session:${sessionId}`)).map((d) => d.source!.id)
}

/** A person's send that names the recordings in it (`ids`): learn from the one edited by hand. */
export async function learnFromSend(sent: string, ids: readonly string[], now = Date.now(), messageId?: string): Promise<EditPair[]> {
  if (messageId) {
    if (seenIds.includes(messageId)) return [] // a retry of the same send
    seenIds.push(messageId)
    if (seenIds.length > SEEN_IDS) seenIds.shift()
  }
  let best: { pairs: EditPair[]; from: (typeof held)[number] } | null = null
  const named = held.filter((d) => d.source && ids.includes(d.source.id) && now - d.at <= WINDOW_MS)
  // One of them went as it was heard: what the others say otherwise was said again, not misheard.
  if (named.some((d) => sentAgainstDictation(d.text, sent).similarity === 1)) return []
  for (const d of named) {
    const pairs = editPairs(d.text, sent)
    if (pairs?.length && (!best || pairs.length < best.pairs.length)) best = { pairs, from: d }
  }
  if (!best) return []
  held.splice(held.indexOf(best.from), 1) // one dictation teaches once
  const pairs = await load()
  if (unreadable) return []
  const today = day(now)
  const promote: EditPair[] = []
  for (const p of best.pairs) {
    let row = pairs.find((x) => x.term === p.term && x.heard === p.heard)
    if (!row) { row = { ...p, count: 0, at: '', days: [] }; pairs.push(row) }
    row.count++
    row.at = new Date(now).toISOString()
    const days = row.days ?? []
    if (!days.includes(today)) {
      row.days = [...days, today].slice(-SIGHTING_DAYS)
      if (row.days.length === SIGHTING_DAYS && days.length === SIGHTING_DAYS - 1) promote.push(p)
    }
  }
  pairs.sort((x, y) => y.at.localeCompare(x.at))
  pairs.length = Math.min(pairs.length, MAX_LEARNED)
  await save(pairs)
  log.stt.info(`learned ${best.pairs.length} correction(s) from an edited dictation`)
  if (promote.length) await promoteToConfig(promote)
  return best.pairs
}

/** Seen on enough days: into config stt_corrections, where the user sees and edits it. */
async function promoteToConfig(pairs: EditPair[]): Promise<void> {
  const { isFollower } = await import('../server-role.js')
  if (isFollower()) return // a follower's config is the leader's copy
  const { migrateStoredConfig } = await import('../config-manager.js')
  let added = 0
  // Read and written under the config lock, so an edit the user saves meanwhile is kept.
  await migrateStoredConfig((doc) => {
    const raw = doc.stt_corrections
    const current: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {}
    added = 0
    for (const p of pairs) {
      const prior = current[p.term]
      const forms = Array.isArray(prior) ? prior.filter((f): f is string => typeof f === 'string') : typeof prior === 'string' ? [prior] : []
      if (forms.some((f) => f.toLowerCase() === p.heard.toLowerCase())) continue
      current[p.term] = [...forms, p.heard]
      added++
    }
    if (!added) return false
    doc.stt_corrections = current
    return true
  })
  if (added) log.stt.info(`stt_corrections gained ${added} form(s) learned from edits`)
}

const HINT_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g

/**
 * A message without Walnut's hint blocks and the line breaks that joined them to it, the person's
 * own text otherwise untouched (never trimmed: Voice Accuracy keeps it as sent).
 */
export function withoutHints(message: string): string {
  if (!message.includes('<system-reminder>')) return message
  return message
    .replace(/^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)+\n*/, '')
    .replace(/\n*(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+$/, '')
    .replace(HINT_BLOCK, '')
}

let started = false

/** Listen to every message a person sends into a session (the leader only). */
export async function startLearningFromSends(): Promise<void> {
  if (started) return
  const [{ bus, EventNames }, { queueSentBy }, { isFollower }] = await Promise.all([
    import('../event-bus.js'), import('../sessions/send-sent-by.js'), import('../server-role.js'),
  ])
  if (isFollower()) return
  started = true
  bus.subscribe('stt-learn-from-sends', (event) => {
    // A leader switch's stop began (lib/leader-clocks.ts): nothing is learned, the corrections file is not written.
    if (homeWritesStopped()) return
    const data = event.data as { sessionId?: unknown; message?: unknown; source?: unknown; sentBy?: unknown; messageId?: unknown; dictationIds?: unknown; dictationText?: unknown } | undefined
    if (typeof data?.message !== 'string') return
    const by = data.sentBy ?? queueSentBy(typeof data.source === 'string' ? data.source : undefined)
    if (by !== 'person') return
    const dictation = dictationOf(data)
    noteSentWithDictations(data.message, dictation)
    // An app that names no take (an older phone): its takes since its last send there, to learn from and never as a pairing.
    const phone = data.source === 'mobile' && typeof data.sessionId === 'string' ? data.sessionId : undefined
    const ids = dictation?.ids ?? (phone ? phoneTakesFor(phone) : [])
    if (phone) lastPhoneSend.set(phone, Date.now())
    if (!ids.length || !held.length) return
    const text = dictation?.text ?? withoutHints(data.message).trim()
    const id = typeof data.messageId === 'string' ? data.messageId : undefined
    void learnFromSend(text, ids, Date.now(), id).catch((err) => log.stt.warn(`learning from an edit failed: ${err instanceof Error ? err.message : String(err)}`))
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}

/**
 * Voice Accuracy keeps what a person sent beside its take, only while its experiment is on. A send
 * naming its recordings (`dictation`, kept on its queue row) pairs with each exactly, on the
 * composer's own text when it came (compare/sent-text.ts); one naming none pairs with a recent
 * dictation only when it is that text, Walnut's hint blocks left out (the dictations are copied now:
 * learning may use one up before the switch is read). Also called by a send that queues no message (the
 * session:send RPC's engine switch, which starts a session).
 */
export function noteSentWithDictations(message: string, dictation?: SentDictation): void {
  const now = Date.now()
  const asSent = withoutHints(message)
  if (dictation?.ids.length) {
    void import('./compare/sent-text.js').then((m) => m.recordSentByIds(dictation.ids, { message: asSent, ...(dictation.text !== undefined ? { boxText: dictation.text } : {}) }, now)).catch(() => {})
    return
  }
  if (!held.some((d) => d.source)) return
  const dictations = held.slice()
  void import('./compare/sent-text.js').then((m) => m.recordSentTextOf(asSent, now, dictations)).catch(() => {})
}

/** Test hook. */
export function _resetLearningForTest(): void {
  held.length = 0
  seenIds.length = 0
  lastPhoneSend.clear()
  learned = null
  loading = null
  unreadable = false
  writing = Promise.resolve()
  started = false
}
