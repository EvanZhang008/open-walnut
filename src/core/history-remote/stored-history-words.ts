/**
 * The words a person reads when a conversation kept in remote history storage cannot be read right
 * now: one sentence per cause, said the same on opening it, on a fork's earlier part and on a
 * message that waits to continue it (web: components/sessions/HistoryNotReadable.tsx).
 *
 * 2026-12-24: the storage's sign-in had expired, and the page said "Its machine did not answer"
 * over a conversation that was safe in the storage: he would think it was lost.
 *
 * The failure reaches a page as text (it crosses a process manager), so its cause is read from it.
 * Only a cause this file knows gets its sentence: "nothing is lost" is said of a failed sign-in
 * alone, "did not answer" of a network failure or a busy storage. Anything else (a stored file
 * gone or damaged, a refusal, a full disk here) is only "could not read this", with the raw reason.
 *
 * The web page imports this file: keep it free of node imports.
 */
import { REMOTE_CREDENTIALS_FAILED } from './credential-failure.js'

export const HISTORY_STORAGE_SIGNED_OUT = 'Walnut is signed out of your history storage. Nothing is lost: everything shows here by itself after you sign in again.'
export const HISTORY_STORAGE_NO_ANSWER = 'Your history storage did not answer. Everything shows here by itself once it can be read.'
export const HISTORY_STORAGE_UNREADABLE = 'Walnut could not read this from your history storage.'

/** What every failure of the storage says somewhere (transcript-offload.ts, transcript-read-through.ts, credential-failure.ts). */
const OF_THE_STORAGE = /could not (?:read|fetch) .{1,600}? from remote storage|in remote storage does not match what was uploaded/is
const NETWORK = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ENETDOWN)\b|socket hang up/
const BUSY = /timed? ?out|did not (?:answer|finish)|reduce your request rate|SlowDown|ServiceUnavailable|InternalError|internal error|RequestTimeout/i
const TOKEN_EXPIRED = /ExpiredToken|token (?:included in the request )?(?:has|is) expired|security token .{0,40}(?:expired|invalid)/i
const CLIP = 300

export interface StoredHistoryFailure {
  /** The sentence for the person. */
  words: string
  /** The raw reason, only when the sentence does not name the cause. */
  detail?: string
}

/** What a failed read of stored history says (an error, its text, or a text `storedHistoryText` made), or null: no failure of the storage. */
export function storedHistoryFailure(err: unknown): StoredHistoryFailure | null {
  const text = (err instanceof Error ? err.message : String(err ?? '')).trim()
  if (text.includes(HISTORY_STORAGE_SIGNED_OUT)) return { words: HISTORY_STORAGE_SIGNED_OUT }
  if (text.includes(HISTORY_STORAGE_NO_ANSWER)) return { words: HISTORY_STORAGE_NO_ANSWER }
  const said = text.indexOf(HISTORY_STORAGE_UNREADABLE)
  if (said >= 0) {
    const detail = text.slice(said + HISTORY_STORAGE_UNREADABLE.length).trim()
    return { words: HISTORY_STORAGE_UNREADABLE, ...(detail ? { detail } : {}) }
  }
  const signIn = text.includes(REMOTE_CREDENTIALS_FAILED)
  if (!signIn && !OF_THE_STORAGE.test(text)) return null
  if (NETWORK.test(text)) return { words: HISTORY_STORAGE_NO_ANSWER }
  if (signIn || TOKEN_EXPIRED.test(text)) return { words: HISTORY_STORAGE_SIGNED_OUT }
  if (BUSY.test(text)) return { words: HISTORY_STORAGE_NO_ANSWER }
  return { words: HISTORY_STORAGE_UNREADABLE, detail: text.slice(0, CLIP) }
}

/** The same as one text, for a field that carries a reason (a history answer, a waiting message): the sentence, then the raw reason. */
export function storedHistoryText(err: unknown): string | null {
  const f = storedHistoryFailure(err)
  return f && (f.detail ? `${f.words} ${f.detail}` : f.words)
}
