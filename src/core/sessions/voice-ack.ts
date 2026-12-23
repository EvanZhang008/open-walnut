/**
 * Voice mode's quick acknowledgement: the one short sentence the person hears right after they
 * stop talking, while the session they talk to is already at work on the message.
 *
 * The session itself is too slow for it: measured on real use (2026-12-20 and 22, 23 rounds), its
 * first written sentence came 7 s after the send in the middle and 22 s at worst, because it thinks
 * over a long conversation first, or is in the middle of a tool. So a small model writes the
 * sentence from the person's own words, beside the send and never in front of it: nothing here
 * delays the message or the session's work.
 *
 * What it may say is held narrow, since it speaks before anything is known: what it heard and that
 * it is being looked at. Never a result, a time, or that something is done (the prompt, with
 * `saysTooMuch` and `withoutSoon` as the net under it). The client says it only once the session has the message
 * (web/src/voice/quick-ack.ts), and `busy` words it for a session that finishes a step first.
 *
 *   work    the session has to look or do something: say the sentence
 *   answer  it can be answered from what is known: said only when the answer does not come at once
 *   none    thanks, a goodbye, a bare yes: nothing is said
 */

import { log } from '../../logging/index.js'
import { prepareSpokenPiece, type SpokenText } from '../tts/spoken-text.js'
import type { Config } from '../types.js'
import { replyLanguageText } from './output-mode.js'

export type VoiceAckKind = 'work' | 'answer' | 'none'

export interface VoiceAckAsk {
  /** What the person just said. */
  words: string
  /** The last thing read aloud to them, for what "that" means. */
  before?: string
  /** The acknowledgements said lately, newest last: this one is worded another way. */
  said?: string[]
  /** The session is in the middle of a turn: it gets to the message after its current step. */
  busy?: boolean
}

export interface VoiceAck {
  kind: VoiceAckKind
  /** What to say; null with `none`, or when the model wrote nothing that may be said. */
  say: SpokenText | null
}

/** An acknowledgement later than this is no use; the model is given up on. */
export const ACK_CAP_MS = 4_000
/** Longest sentence said (characters). A longer one is no acknowledgement any more. */
const MAX_SAY_CHARS = 140
/** The Claude Code CLI's name for its small model. */
const CLI_MODEL = 'haiku'
const MAX_WORDS_CHARS = 2_000
const MAX_BEFORE_CHARS = 600
const MAX_SAID = 5

type Ask = (system: string, input: string) => Promise<string>
let override: Ask | null = null

/** Test servers put a scripted model here; a test run never reaches a real one. */
export function setVoiceAckModel(fn: Ask | null): void {
  override = fn
}

/** A model can write the acknowledgement here (voice status `ack`): the client then asks for it, and tells the session not to write its own. */
export async function voiceAckAvailable(config: Config): Promise<boolean> {
  if (override) return true
  const { backgroundAiDisabled } = await import('../cheap-model.js')
  if (backgroundAiDisabled()) return false
  const { directUnconfigured } = await import('../ai/ai-direct.js')
  return !(await directUnconfigured())
}

/**
 * How the sentence is built, another way each time: told only to word it differently, the model
 * wrote 14 of 20 in one mould ("<topic>, I'm off to look", 2026-12-23). Each shape says that the thing
 * is looked at or thought over: an "okay" with only the thing after it agrees to do it.
 */
export const ACK_SHAPES = {
  start: [
    'begin with a short "okay", then that you look at the thing',
    'begin with "let me" and what you look at, the thing at the end; no comma',
    'only a few words: the thing, then "let me see"',
    'begin with the word for "I" in their language, then think it over or go through it, the thing at the end; no comma',
    'begin with "hm" or its like, then that you think about the thing',
    'say back what they want to know, as "whether ..." or "why ...", then that you take a look',
  ],
  busy: [
    'begin with a short "okay", then that you look at the thing next',
    'begin with "after this step", then that you look at the thing',
    'the thing first, then that you look at it next',
    'begin with "first the step I am on", then that you look at the thing',
  ],
} as const

function shapeFor(busy: boolean): string {
  const shapes = ACK_SHAPES[busy ? 'busy' : 'start']
  return shapes[Math.floor(Math.random() * shapes.length)]!
}

/** One text for every call, so a Claude Code login keeps one booted child for it. */
export function voiceAckSystem(config: Config): string {
  const language = replyLanguageText(config)
  return [
    'You are an assistant a person talks to by voice. Your real answer takes a while, so you first say one short sentence that shows you heard them. Write only that sentence, as "I"; do not answer them.',
    'Answer with one JSON object and nothing else: {"kind":"work"|"answer"|"none","say":"..."}',
    'kind: "work" when you must look something up, check, change or make something; "answer" when you can reply from what you know (an opinion, an explanation, small talk with a question in it); "none" for thanks, a goodbye, or a remark that asks for nothing (then say is ""). A yes to a question in what they heard last starts that work: "work".',
    'say: one sentence, the way a colleague would say it out loud, at most 20 Chinese characters or 12 English words. Name the thing they talked about, in their own words, so they know they were heard. Address them informally.',
    'The message says where you stand. "starting now": say you are looking at it or thinking about it ("The deploy from yesterday, let me look."). "busy": you finish the step you are on first, so say that this comes after it ("The font size, right after this step."), never that you are on it now.',
    'You know nothing yet: never give a result, a guess, an opinion, or that anything is done, found, sent, noted or saved. Never say how soon: no "right away", "immediately", "in a moment", nor their like in any language. When they ask for an action (send, delete, publish, deploy, change, rename, fix) or say yes to one, never say you do it, only that you look at it ("The mail to Tom, let me look at it."). Never ask a question.',
    'The message gives a shape for the sentence: build it that way, in the natural words of your language, not translated word for word.',
    'No markdown, no emoji, no quotes inside say.',
    language
      ? `Language of say: follow this setting of theirs, whatever language they spoke: ${language}`
      : 'Language of say: the language they spoke.',
  ].join('\n')
}

export function voiceAckInput(ask: VoiceAckAsk, shape = shapeFor(!!ask.busy)): string {
  const before = ask.before?.trim().slice(-MAX_BEFORE_CHARS)
  const said = (ask.said ?? []).map((s) => s.trim().slice(0, MAX_SAY_CHARS)).filter(Boolean).slice(-MAX_SAID)
  return [
    ...(before ? [`What they heard last, for context only:\n${before}`] : []),
    ...(said.length ? [`Said lately; open and word this one differently:\n${said.map((s) => `- ${s}`).join('\n')}`] : []),
    `Where you stand: ${ask.busy ? 'busy, this comes after the step you are on' : 'starting now'}`,
    `Shape of say (its English words describe it, none of them is said in another language): ${shape}`,
    `They just said:\n${ask.words.trim().slice(0, MAX_WORDS_CHARS)}`,
  ].join('\n\n')
}

/** One clause of the sentence: a claim is excused only by a question in its own clause. */
const CLAUSE = /[\uff0c\u3002\uff01\uff1f\uff1b\u3001,.!?;:\u2014]+/
const ASKED = /\u662f\u4e0d\u662f|\u6709\u6ca1\u6709|\u662f\u5426|\u6ca1\u6709?$|\u4e3a\u4ec0\u4e48|\b(?:whether|if|why)\b/i
/** "already ...ed", "fixed it", "sent": something is over, and nothing has begun. */
const DONE = new RegExp([
  '\\u5df2\\u7ecf?(?:[^\\u7684]*\\u4e86(?!\\u7684)|\\u4fee\\u597d|\\u641e\\u5b9a|\\u53d1\\u9001|\\u53d1\\u51fa|\\u5b8c\\u6210|\\u4fee\\u590d|\\u5904\\u7406|\\u5220\\u9664|\\u66f4\\u65b0|\\u90e8\\u7f72|\\u4fdd\\u5b58|\\u8bb0\\u5f55|\\u63d0\\u4ea4)',
  '(?:\\u67e5|\\u641e|\\u5f04|\\u505a|\\u4fee|\\u53d1|\\u5220|\\u6539|\\u5904\\u7406|\\u8bb0|\\u8c03|\\u5b58|\\u627e\\u5230|\\u4fee\\u590d|\\u5b8c\\u6210|\\u90e8\\u7f72|\\u5220\\u9664|\\u66f4\\u65b0|\\u53d1\\u9001|\\u63d0\\u4ea4|\\u4fdd\\u5b58)(?:\\u5230|\\u5b9a|\\u597d|\\u5b8c|\\u6389|\\u51fa\\u53bb|\\u4e0b|\\u4e0b\\u6765)*\\u4e86(?!\\u4ec0\\u4e48|\\u591a\\u5c11|\\u7684)',
  "\\b(?:i|i've|i have|we|we've)\\s+(?:already\\s+|just\\s+|now\\s+)*(?:done|did|fixed|sent|found|finished|checked|completed|deleted|updated|changed|deployed|saved|noted)\\b",
  "(?:\\b(?:is|are|was|were|has been|have been|been)|'s|'re)\\s+(?:already\\s+|just\\s+|now\\s+|all\\s+)*(?:done|fixed|sent|found|finished|checked|completed|deleted|updated|changed|deployed|saved|noted|ready|set)\\b",
  '^\\s*(?:all\\s+)?(?:done|fixed|sent|finished|completed|deleted|updated|deployed|saved|noted)\\b',
].join('|'), 'i')
/** The action itself under way ("sending it"): only the session knows whether it does that at all. Looking at it is true. */
const DOING = new RegExp([
  '(?:\\u6b63\\u5728|\\u8fd9\\u5c31|\\u6211\\u6765|\\u6211\\u53bb|\\u6211\\u5c31|\\u9a6c\\u4e0a\\u5c31?|\\u73b0\\u5728\\u5c31)(?:\\u7ed9[^\\uff0c]{0,8}?|\\u5e2e\\u4f60|\\u628a[^\\uff0c]{0,16}?)?(?:\\u518d|\\u91cd\\u65b0)?(?:\\u8dd1|\\u53d1|\\u5220|\\u63d0\\u4ea4|\\u90e8\\u7f72|\\u5408\\u5e76|\\u63a8\\u9001)',
  "(?:\\bi'm|\\bi am|^)\\s*(?:now\\s+)?(?:sending|deleting|publishing|deploying|merging|submitting|pushing|removing)\\b",
].join('|'), 'i')
/** Under way now: false for a session that finishes another step first. */
const NOW = /\u6b63\u5728|\bon it\b|\b(?:looking|checking|working|thinking)\b[^,.]*\bnow\b/i

/** The sentence says something that is not known, or not so: a thing done, an action under way, or (`busy`) that it is looked at already. */
export function saysTooMuch(say: string, busy = false): boolean {
  return say.replace(/[\u2018\u2019]/g, "'").split(CLAUSE).some((clause) => !ASKED.test(clause) && (DONE.test(clause) || DOING.test(clause) || (busy && NOW.test(clause))))
}

/**
 * Words that promise how soon are taken out where they only do that: before what "I" do next, or at
 * the sentence's ends. In the matter itself they stay ("the certificate that is about to expire").
 */
const SOON_ZH = /(?:(?:\u9a6c\u4e0a|\u7acb\u523b|\u7acb\u5373|\u73b0\u5728)\u5c31?|\u8fd9\u5c31)(?=\u53bb|\u6765|\u5f00\u59cb|\u770b|\u67e5|\u5904\u7406|\u529e|\u6309|\u7167|\u5f04|\u7ed9\u4f60|\u5e2e\u4f60)/g
const SOON_EN = /^(?:right away|immediately|at once)\s*,\s*|\s*,?\s*\b(?:right away|immediately|at once|in a (?:moment|second|minute))(?=[.!]?$)/gi
export function withoutSoon(say: string): string {
  return say.trim().replace(SOON_ZH, '').replace(SOON_EN, '').trim()
}

/**
 * "I'll do it next" agrees to an action only the session decides on: said as "I'll look at it next"
 * instead, which is true and still an answer, where refusing it would leave the person in silence.
 */
const NEXT_DO_ZH = /(?<!\u4f60|\u8981\u4e0d\u8981|\u6709\u6ca1\u6709)(\u63a5\u7740|\u63a5\u4e0b\u6765|\u7ee7\u7eed|\u5c31\u53bb|\u5c31\u6765|\u5c31|\u6211\u53bb|\u6211\u6765|\u6211\u518d|\u518d)(?:\u4fee\u6539|\u6539\u540d|\u5904\u7406|\u63d0\u4ea4|\u90e8\u7f72|\u5408\u5e76|\u63a8\u9001|\u5220\u9664|\u53d1\u9001|\u5199|\u5f04|\u6539|\u529e|\u505a|\u641e|\u4fee|\u53d1|\u5220|\u8dd1)(?=\u4e00\u4e0b|\u521a\u624d|\u8fd9|\u90a3|\u4f60|[\uff0c\u3002\uff01,.!]|$)/g
const NEXT_DO_EN = /\b(i'll|i will|let me|then i)\s+(?:do|fix|change|rename|update|handle|delete|remove|send|run|deploy|publish|merge|push|submit)\b(?=\s+(?:it|that|this|them|those|these|the|your)\b)/gi
/** Such a promise in words that cannot be turned: not said at all. */
const PROMISE = new RegExp([
  '(?:\\u63a5\\u7740|\\u63a5\\u4e0b\\u6765|\\u7ee7\\u7eed|\\u6211\\u53bb|\\u6211\\u6765|\\u6211\\u5c31|\\u5e2e\\u4f60|\\u9a6c\\u4e0a|\\u6211(?=\\u518d))\\u518d?(?:\\u628a[^\\uff0c]{1,16}?)?(?:\\u5220|\\u53d1(?!\\u73b0)|\\u63d0\\u4ea4|\\u90e8\\u7f72|\\u5408\\u5e76|\\u63a8\\u9001|\\u4fee|\\u6539|\\u5199)',
  '\\u5c31\\u5199',
  "\\b(?:i'll|i will|let me|i'm going to|then i)\\s+(?:(?:just|now|then|also|go ahead and)\\s+)*(?:delete|remove|send|fix|change|rename|run(?!\\s+through)|deploy|publish|merge|push|submit|write)\\b",
].join('|'), 'i')
/** The matter itself, not what the session does: what "you" do next, or a question about it. */
const MATTER = /\u4f60(?:\u63a5\u7740|\u63a5\u4e0b\u6765|\u7ee7\u7eed)|\u54ea|\u4ec0\u4e48|\u600e\u4e48|\u8981\u4e0d\u8981|\u662f\u4e0d\u662f/
const promises = (say: string): boolean => say.split(CLAUSE).some((clause) => !MATTER.test(clause) && PROMISE.test(clause))
export function onlyLooks(say: string): string {
  return say.replace(NEXT_DO_ZH, '$1\u770b').replace(NEXT_DO_EN, '$1 look at')
}

/** The shapes are in English, and their opening words are sometimes left before a Chinese sentence ("let me" there is its "I"). */
const SHAPE_WORDS = /^(I|let me|let me see|okay|ok|hm+|after this step|first)(?![a-z'])[\s\uff0c,\u2026.]*(?=[\u4e00-\u9fff])/i

/** The model's answer as an acknowledgement. Out of shape is a `failed` one, so a client stops counting on it. */
export function parseVoiceAck(raw: string, busy = false): VoiceAck & { failed?: boolean; /** The sentence as written, when it may not be said (a claim, a promise, too long). */ refused?: string } {
  const failed = { kind: 'none' as const, say: null, failed: true }
  const json = /\{[\s\S]*\}/.exec(raw)?.[0]
  if (!json) return failed
  let row: { kind?: unknown; say?: unknown }
  try { row = JSON.parse(json) as typeof row } catch { return failed }
  if (row.kind === 'none') return { kind: 'none', say: null }
  if ((row.kind !== 'work' && row.kind !== 'answer') || typeof row.say !== 'string') return failed
  const kind = row.kind
  const wrote = row.say.replace(/\s+/g, ' ').replace(/[\u2018\u2019]/g, "'").trim()
    .replace(SHAPE_WORDS, (_all, word: string) => (/^let me$/i.test(word) ? '\u6211' : ''))
  const say = onlyLooks(withoutSoon(wrote))
  // As written too: a word taken out may be the one that shows an action is claimed.
  if (!say || say.length > MAX_SAY_CHARS || saysTooMuch(wrote, busy) || saysTooMuch(say, busy) || promises(say)) return { kind, say: null, ...(say ? { refused: wrote } : {}) }
  return { kind, say: prepareSpokenPiece(say) }
}

/** Said when the sentence written may not be: true whatever they asked, and no silence for it. */
const PLAIN = {
  zh: { start: ['\u55ef\uff0c\u6211\u5148\u770b\u770b\u3002', '\u597d\uff0c\u6211\u770b\u4e00\u4e0b\u3002', '\u6211\u6765\u60f3\u60f3\u3002'], busy: ['\u597d\uff0c\u624b\u4e0a\u8fd9\u6b65\u5b8c\u4e86\u5c31\u770b\u3002', '\u55ef\uff0c\u8fd9\u6b65\u4e4b\u540e\u6211\u770b\u770b\u3002'] },
  en: { start: ['Okay, let me take a look.', 'Hm, let me think about that.', 'Let me see.'], busy: ["Okay, I'll look at that after this step.", "After this step, I'll take a look at that."] },
} as const

const letters = (text: string) => text.replace(/[^\p{L}]+/gu, '')

/** A plain sentence in the language of the refused one, not one they heard lately; null for a language it has none in. */
export function plainAck(refused: string, busy: boolean, said: readonly string[] = []): string | null {
  // Kana and hangul are looked for first: Japanese has Chinese characters too.
  if (/[\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff]/.test(refused)) return null
  // A name or a title of the other script does not change the language: the one with more words is it.
  const chinese = (refused.match(/[\u4e00-\u9fff]/g) ?? []).length > (refused.match(/[a-z]+(?:'[a-z]+)?/gi) ?? []).length
  // Latin letters are not only English.
  if (!chinese && !/(?<!\p{L})(?:the|it|this|that|let|i'll|i'm|i already|you|your)(?!\p{L})/iu.test(refused)) return null
  const lines: readonly string[] = PLAIN[chinese ? 'zh' : 'en'][busy ? 'busy' : 'start']
  const fresh = lines.filter((line) => !said.some((s) => letters(s) === letters(line)))
  const from = fresh.length ? fresh : lines
  return from[Math.floor(Math.random() * from.length)]!
}

/**
 * Where the direct API answers: the main provider when it is one, else the direct route beside a
 * Claude Code login, but only with credentials set for it. Null: the Claude Code CLI's warm child.
 * (cheap-model.ts takes a Bedrock route for granted when no provider is configured; without
 * credentials every acknowledgement of such an install failed first and then met a cold child.)
 */
async function directRoute(config: Config): Promise<{ provider?: string; model?: string } | null> {
  const { fastCallRoute, fastModelFor, fastModelRidesCli } = await import('../cheap-model.js')
  if (!fastModelRidesCli(config)) return { model: fastModelFor(config) }
  const route = fastCallRoute(config)
  if (!route) return null
  const { bedrockCredentialed } = await import('../../model/providers/default-provider.js')
  return Object.keys(config.providers ?? {}).length || bedrockCredentialed(config) ? route : null
}

/**
 * The model: the direct API when there is one (it answers in about a second); on a Claude Code
 * login the warm micro child (about two), never a `claude -p` spawned for it (5 s and up).
 */
async function askModel(config: Config, system: string, input: string, signal: AbortSignal): Promise<string> {
  if (override) return override(system, input)
  const { backgroundAiDisabled } = await import('../cheap-model.js')
  if (backgroundAiDisabled()) throw new Error('no model may be called here')
  const route = await directRoute(config)
  if (route) {
    const [{ sendMessage }, { directRouteBroken, fastCallText, fastModelRidesCli, noteDirectRouteFailed }] =
      await Promise.all([import('../../model/model.js'), import('../cheap-model.js')])
    try {
      return fastCallText(await sendMessage({
        system,
        messages: [{ role: 'user', content: input }],
        // A cap this small also turns thinking off for a model that thinks by default (model.ts): a person waits on this line.
        config: { maxTokens: 1000, ...(route.provider ? { provider: route.provider } : {}), ...(route.model ? { model: route.model } : {}) },
        signal,
        usage: { source: 'voice-ack', agentId: 'voice-ack' },
      }), ACK_CAP_MS)
    } catch (err) {
      // A route that does not work here is left alone for some minutes: the next one asks the CLI, which boots meanwhile.
      if (route.provider && fastModelRidesCli(config) && !signal.aborted && directRouteBroken(err)) {
        noteDirectRouteFailed(route.provider)
        void warmVoiceAck(config)
      }
      throw err
    }
  }
  const { runMicroClaude } = await import('../../providers/micro-claude.js')
  const run = await runMicroClaude({ system, prompt: input, model: CLI_MODEL, timeoutMs: ACK_CAP_MS, warm: true, signal })
  try {
    const { usageTracker } = await import('../usage/index.js')
    usageTracker.record({ source: 'voice-ack', agentId: 'voice-ack', model: CLI_MODEL, external_cost_usd: run.costUsd ?? 0, duration_ms: run.durationMs, ...(run.sessionId ? { sessionId: run.sessionId } : {}) })
  } catch { /* accounting never fails the call */ }
  return run.response
}

/** The acknowledgement for `ask`, within ACK_CAP_MS. Never throws: with no sentence the person simply hears the answer first. */
export async function writeVoiceAck(config: Config, ask: VoiceAckAsk): Promise<VoiceAck & { ms: number; failed?: boolean }> {
  const since = Date.now()
  const cap = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { cap.abort(); reject(new Error(`no acknowledgement within ${ACK_CAP_MS} ms`)) }, ACK_CAP_MS)
  })
  try {
    const work = askModel(config, voiceAckSystem(config), voiceAckInput(ask), cap.signal)
    work.catch(() => {})
    const raw = await Promise.race([work, late])
    const { refused, ...ack } = parseVoiceAck(raw, !!ask.busy)
    const plain = refused ? plainAck(refused, !!ask.busy, ask.said) : null
    if (plain) ack.say = prepareSpokenPiece(plain)
    const ms = Date.now() - since
    log.web.info('voice ack written', { kind: ack.kind, chars: ack.say?.text.length ?? 0, busy: !!ask.busy, ms, ...(ack.failed ? { unreadable: true } : refused ? { refused: true, plain: !!plain } : {}) })
    return { ...ack, ms }
  } catch (err) {
    const ms = Date.now() - since
    log.web.warn('voice ack failed', { ms, error: err instanceof Error ? err.message : String(err) })
    return { kind: 'none', say: null, ms, failed: true }
  } finally {
    clearTimeout(timer)
  }
}

/** Voice mode opened: on a Claude Code login the micro child boots now, so the first acknowledgement does not wait for it. */
export async function warmVoiceAck(config: Config): Promise<void> {
  try {
    if (override || !(await voiceAckAvailable(config))) return
    if (await directRoute(config)) return
    const { prewarmMicroClaude } = await import('../../providers/micro-claude-warm.js')
    prewarmMicroClaude({ system: voiceAckSystem(config), model: CLI_MODEL, tools: [] })
  } catch (err) {
    log.web.warn('voice ack warm-up failed', { error: err instanceof Error ? err.message : String(err) })
  }
}
