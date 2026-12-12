/**
 * Progress lines in another language than the user's Reply language, translated for him before he
 * sees them. A progress line (the words a tool call follows) is no final reply, so the turn-end check
 * never sends it back, and the views leave such a line out (lib/reply-language-live.ts
 * stepMissesScript). 2026-12-02, Walnut VP for the user: leaving it out is only a stop-gap, he reads
 * fewer lines; show it translated instead, by a cheap model, only where he reads it; a translation
 * that fails or comes late leaves the line out as before. No reminder goes to the session (his
 * 11-20 "remove this remidner, we don't need"): only what he reads changes.
 *
 * One call translates up to BATCH lines (a JSON array in, one out), on the fast model
 * (fast-model-call.ts), recorded under the usage source `progress-translate`. A translation is kept
 * in memory by the line's own words (CACHE lines): each line is translated once per server run.
 * A translation that still misses his script is not kept. Only while the `reply_language_gate`
 * experiment is on (readReplyLanguageGate's script).
 */
import { createHash } from 'node:crypto'
import { log } from '../../logging/index.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'
import { callFastModel } from '../fast-model-call.js'
import { stepMissesScript } from '../../lib/reply-language-live.js'
import type { Script } from '../../lib/reply-language.js'

/** Lines one call translates. */
export const BATCH = 20
/** Translations kept, at most. */
const CACHE = 5_000
/** Characters of translations kept, at most (2 MB as UTF-16): a few long lines never hold more. */
const CACHE_CHARS = 1_000_000
/** A line longer than this is not translated (it stays out): a translation of part of it would read as all of it. */
export const MAX_CHARS = 4_000
/** Lines one read may ask for (the newest); the rest of a long history is asked by the reads that show them. */
export const MAX_LINES = 60
/** Batches in flight at once; more wait their turn. */
const MAX_CALLS = 2
/** How long a line that could not be translated (the call failed, or its answer still misses his script) is not asked again. */
const FAILED_MS = 10 * 60_000
/** A direct API call's budget. */
const CALL_MS = 15_000
/**
 * How long a phone's transcript read waits for its progress lines' translations before it answers
 * (the rest stay out). It is part of that one request's wait, so the read before it is given that
 * much less (web/routes/session-stream-v1.ts PHONE_READ_BUDGET_MS).
 */
export const STEP_TRANSLATE_WAIT_MS = 2_500

const cache = new Map<string, string>()
let cacheChars = 0
const inflight = new Map<string, Promise<void>>()
const failed = new Map<string, number>()
let running = 0
const waiting: Array<() => void> = []

async function slot(): Promise<() => void> {
  if (running >= MAX_CALLS) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  return () => { running--; waiting.shift()?.() }
}

function noteFailed(lines: readonly string[]): void {
  const now = Date.now()
  for (const l of lines) { const k = keyOf(l); failed.delete(k); failed.set(k, now) }
  while (failed.size > CACHE) failed.delete(failed.keys().next().value as string)
}

function failedLately(text: string): boolean {
  const at = failed.get(keyOf(text))
  return at !== undefined && Date.now() - at < FAILED_MS
}

const keyOf = (text: string): string => createHash('sha1').update(text).digest('hex')

/** The translation of `text` when one is kept. */
export function translatedStep(text: string): string | undefined {
  const k = keyOf(text)
  const hit = cache.get(k)
  if (hit !== undefined) { cache.delete(k); cache.set(k, hit) }
  return hit
}

function forget(k: string): void {
  const old = cache.get(k)
  if (old === undefined) return
  cacheChars -= k.length + old.length
  cache.delete(k)
}

function keep(text: string, zh: string): void {
  const k = keyOf(text)
  forget(k)
  cache.set(k, zh)
  cacheChars += k.length + zh.length
  while (cache.size > CACHE || cacheChars > CACHE_CHARS) forget(cache.keys().next().value as string)
}

// Keys are sha1 hex (40 characters); the failed list holds keys only.
registerMemoryHolder({
  name: 'step-translate.translations',
  budgetBytes: 2 * (CACHE_CHARS + CACHE * 40 + 4_096),
  read: () => ({ entries: cache.size + failed.size, chars: cacheChars + failed.size * 40 }),
})

/** The system prompt of one call; `rule` is the user's Reply language setting, as he wrote it. */
export function translatePrompt(rule: string): string {
  return 'You translate short progress notes an AI agent wrote between its tool calls, for a user whose reply-language '
    + `setting says: "${rule.replace(/\s+/g, ' ').trim()}". The input is a JSON array of notes. Answer with a JSON array `
    + 'of strings only, the same length and order, each note written in that language: keep code, commands, file paths, '
    + 'identifiers, names and numbers exactly as they are, translate the rest faithfully and briefly, add nothing.'
}

/** The translations of one call's answer: a JSON array of `n` strings (code fences around it allowed); null when it is none. */
export function parseTranslations(text: string, n: number): string[] | null {
  const m = /\[[\s\S]*\]/.exec(text)
  if (!m) return null
  try {
    const arr = JSON.parse(m[0]) as unknown
    return Array.isArray(arr) && arr.length === n && arr.every((s) => typeof s === 'string') ? arr as string[] : null
  } catch { return null }
}

async function translateBatch(lines: string[], rule: string, script: Script): Promise<void> {
  const done = await slot()
  const started = Date.now()
  try {
    const { text } = await callFastModel({
      system: translatePrompt(rule),
      input: JSON.stringify(lines),
      source: 'progress-translate',
      directMs: CALL_MS,
      maxTokens: 4_096,
    })
    const out = parseTranslations(text, lines.length)
    let kept = 0
    const missed: string[] = []
    for (let i = 0; i < lines.length; i++) {
      const zh = out?.[i]?.trim()
      if (zh && !stepMissesScript(zh, script)) { keep(lines[i]!, zh); kept++ }
      else missed.push(lines[i]!)
    }
    noteFailed(missed)
    log.session.info('progress lines translated for the user', { lines: lines.length, kept, ms: Date.now() - started, parsed: !!out })
  } catch (err) {
    noteFailed(lines)
    log.session.info('progress lines: translation failed, they stay out', { lines: lines.length, ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) })
  } finally {
    done()
  }
}

/**
 * Translates the lines of `texts` that miss the user's script and have no translation yet (the
 * newest MAX_LINES of them, none longer than MAX_CHARS, none that failed in the last FAILED_MS), and
 * waits at most `waitMs` for them (0: starts them and returns; nothing new to ask: no wait). Returns
 * each line's translation that is kept by then. A line already being translated is not asked again.
 */
export async function translateSteps(texts: readonly string[], waitMs: number): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (process.env.WALNUT_REPLY_LANGUAGE_GATE === '0' || texts.length === 0) return out
  const { readReplyLanguageGate } = await import('../reply-language-gate-setting.js')
  const gate = await readReplyLanguageGate()
  if (!gate.rule || !gate.script) return out
  const script = gate.script
  const todo: string[] = []
  const waits: Promise<void>[] = []
  for (const t of [...new Set(texts)].slice(-MAX_LINES * 4)) {
    if (t.length > MAX_CHARS || !stepMissesScript(t, script)) continue
    const hit = translatedStep(t)
    if (hit !== undefined) { out.set(t, hit); continue }
    if (failedLately(t)) continue
    const pending = inflight.get(keyOf(t))
    if (pending) waits.push(pending)
    else todo.push(t)
  }
  todo.splice(0, Math.max(0, todo.length - MAX_LINES))
  for (let i = 0; i < todo.length; i += BATCH) {
    const lines = todo.slice(i, i + BATCH)
    const run = translateBatch(lines, gate.rule, script).finally(() => { for (const l of lines) inflight.delete(keyOf(l)) })
    for (const l of lines) inflight.set(keyOf(l), run)
    waits.push(run)
  }
  if (waits.length && waitMs > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); timer.unref?.() })
    await Promise.race([Promise.all(waits), late]).finally(() => clearTimeout(timer))
  }
  for (const t of todo) { const hit = translatedStep(t); if (hit !== undefined) out.set(t, hit) }
  for (const t of texts) { if (!out.has(t)) { const hit = translatedStep(t); if (hit !== undefined) out.set(t, hit) } }
  return out
}

/** Test seam: forget every translation. */
export function resetStepTranslations(): void {
  cache.clear()
  cacheChars = 0
  inflight.clear()
  failed.clear()
}
