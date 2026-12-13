/**
 * The user's Reply language setting as a line of every session's system prompt (2026-11-06, the
 * user: "just remove reply language"; it rode messages as a hint, every message for a while, with
 * a correction line in a language of Walnut's own). It is a standing rule, so it lives where rules
 * live: the prompt, and a change reaches a running session as a changed default instruction
 * (instruction-notice.ts). Empty setting, no line, so a fresh install says nothing about language.
 *
 * The prompt builders are sync, so the setting is read here and kept; every async path that builds
 * or compares a prompt calls refreshReplyLanguage first, as it does for USER.md.
 */

import { createHash } from 'node:crypto'
import { versionedBlock } from './instruction-diff.js'
import { STILL_THE_USERS } from '../approval-kinds.js'
import { replyLanguageText } from './output-mode.js'
import { outwardSettingOf, type OutwardSetting } from '../../lib/outward-language.js'

const SYNC_STALE_MS = 5_000

let cached: string | null = null
/** The Approvals switch (approvals/ask-me.ts), read with the language: both are the user's settings in the prompt. */
let askMe = true
/** The real-use watch experiment (core/usage-watch/gate.ts), read with them: its rule is in the prompt only while on. */
let realUse = false
/** Words for other people (lib/outward-language.ts), read with them: a prompt line and the outward hook. */
let outward: OutwardSetting | null = null
let checkedAt = 0
/** A read of the config succeeded at least once (block-sources.ts: before that the language is unknown, not gone). */
let readOnce = false
let inflight: Promise<string | null> | null = null

/** Read the setting again; what a session's prompt says now. Never throws. */
export function refreshReplyLanguage(): Promise<string | null> {
  if (inflight) return inflight
  const read = (async () => {
    try {
      const { getConfig } = await import('../config-manager.js')
      // The setting alone decides (empty = no line). An old reply-language hint override is not
      // read: Settings no longer shows it, so nobody could see or undo what it did.
      const config = await getConfig()
      cached = replyLanguageText(config)
      const { askMeOf } = await import('../approvals/ask-me.js')
      askMe = askMeOf(config)
      const { experimentalEnabled } = await import('../experimental.js')
      realUse = experimentalEnabled(config.experimental, 'real_use_watch')
      // A fallback config (the file unreadable) says nothing of the user's setting.
      const { isFallbackConfig } = await import('../config-manager.js')
      if (!isFallbackConfig(config)) readOnce = true
      outward = outwardSettingOf(config.session?.outward_language)
      // A replica whose leader sends the user_languages row reads both settings whole (config-manager.ts replicaConfig).
      languagesRow = !!config.user_languages && typeof config.user_languages === 'object'
    } catch { /* keep the last copy */ }
    checkedAt = Date.now()
    return cached
  })().finally(() => { inflight = null })
  inflight = read
  return read
}

let languagesRow = false
/**
 * Whether a replica's config copy carries the leader's user_languages row: then a language missing
 * from it was cleared on the leader, not left out of the copy (sessions/block-sources.ts).
 */
export function languagesCopied(): boolean {
  return languagesRow
}

/** Whether this server has read the setting yet (before that the prompt shows no Reply language). */
export function replyLanguageRead(): boolean {
  return readOnce
}

/** The last copy read, for the sync prompt builders; an old copy starts a refresh for the next caller. */
export function currentReplyLanguage(): string | null {
  if (Date.now() - checkedAt > SYNC_STALE_MS) void refreshReplyLanguage()
  return cached
}

/**
 * The prompt's block, or '' while the setting is empty. A versioned block (instruction-diff.ts), not
 * a plain line: a running session hears a new language, one set back to an earlier one, and a
 * cleared setting ("gone"), and a block skips the notice's 3-hour gap. A plain line was told only
 * when new, so a cleared or restored setting never reached it.
 */
export function replyLanguageLine(text: string | null, arm: ReplyLanguageArm = 'A'): string {
  if (!text?.trim()) return ''
  // B's version hashes its sentence too (8 hex digits, as instruction-diff.ts reads a block's head): a
  // running session of a B task hears the new wording as a changed block, and a reworded sentence again.
  const version = `v${createHash('sha1').update(arm === 'B' ? `${text}\n${ARM_B_SENTENCE}` : text).digest('hex').slice(0, 8)}`
  // 2026-12-02: 79% of progress lines were in English though this named them; it now says when they are written.
  return versionedBlock(`Reply language, the user's setting (${version}): it covers every line the user reads, from the first word of `
    + 'the turn: the short line before each tool call too, and what you send to other tasks (task_send, org_send, a reply): the user reads those chats too.'
    + (arm === 'B' ? ` ${ARM_B_SENTENCE}` : ''),
  version, text.split('\n').map((l) => l.trim()).join('\n'))
}

/**
 * The trial of 2026-12-13 (Walnut VP, after several nodes wrote replies in English for days and the
 * turn-end check sent them back): of 305 replies sent back on 12-11 and 12-12, 247 of the 253 with
 * thinking had thought in English, and a turn that thought in English came out in English 4 times as
 * often as one that did not (13% against 3%, 1,700 turns). An offline replay could not reproduce them
 * (the harness's own prompt and tools are not in a transcript), so the wording is tried on real use:
 * half the tasks, by their id, get one more sentence, and every judged turn logs its arm
 * ("reply language: turn judged"). The arm that sends back fewer replies stays for every task.
 */
export type ReplyLanguageArm = 'A' | 'B'
export const ARM_B_SENTENCE = 'Write it in that language even when what you read (tool results, notes, web pages, other tasks\' replies) '
  + 'or your own thinking is in another; think in it too.'

/** The arm of a task's sessions: half the tasks by the first hex digit of their id's sha1. No task: A. */
export function replyLanguageArm(taskId: string | null | undefined): ReplyLanguageArm {
  if (!taskId) return 'A'
  return parseInt(createHash('sha1').update(taskId).digest('hex')[0]!, 16) % 2 === 1 ? 'B' : 'A'
}

/** The last Approvals switch read, for the sync prompt builders (true until one is read: ask). */
export function currentApprovalsAsk(): boolean {
  if (Date.now() - checkedAt > SYNC_STALE_MS) void refreshReplyLanguage()
  return askMe
}

/**
 * The prompt's line while approvals are off (2026-11-12, the user: "somehow AI need my approval for
 * post etc ... I want it to be off by default don't need my approval for anything"). The switch
 * changes what Walnut stops, never whose decision a step is (2026-11-17, approval-kinds.ts: a VP
 * read the old "an outward message is not the user's decision now" and signed him up for a
 * colleague's office hour in his name). On: no line, the charter as it is.
 */
export function approvalsLine(ask: boolean): string {
  if (ask) return ''
  const still = Object.values(STILL_THE_USERS)
  return 'Approvals are off (the user\'s setting, Settings \u203a General): Walnut no longer stops a post, a mail, '
    + 'a browser step or a command on another host for the user\'s yes; it records each (a `walnut approve` in a '
    + 'script still asks the user). The switch changes only what Walnut stops, never whose decision a step is: '
    + `still get the user's own explicit yes before ${still.slice(0, -1).join(', ')}, or ${still[still.length - 1]}, `
    + 'and settle a teammate\'s ask of those kinds (task_send answers_ask) only with user_words quoting them.\n\n'
}

/** The last real-use experiment read, for the sync prompt builders (false until one is read). */
export function currentRealUseWatch(): boolean {
  if (Date.now() - checkedAt > SYNC_STALE_MS) void refreshReplyLanguage()
  return realUse
}

/**
 * The prompt's rule while the real-use watch is on (2026-11-21, the user, after a tool's answer was
 * cut three times in one day: "it need to not just complete the task, need to have some monitoring
 * to gather real world feedback ... for each task taht change these kind of thing"). Off: no line.
 */
export function realUseLine(on: boolean): string {
  if (!on) return ''
  return 'Real use: a change you ship (a land, deploy or publish) is watched in real use after it ships. Before you '
    + 'complete a task that shipped, arm a watch on what you changed: usage_watch {"action":"set","targets":["op:<tool>", '
    + '"route:GET /api/...", "page:<part>"],"who":"this task","check_after":"24h"}; task_complete refuses without one. '
    + 'Only copy, colour, docs or tests, a ship that did not happen, or one watched outside Walnut (a pipeline alarm): usage_watch {"action":"exempt","kind":"copy|colour|docs|tests|not_shipped|watched_elsewhere","reason":...}. '
    + 'An alarm on your targets comes to this task until the check time: fix it there.\n\n'
}

/** The last outward setting read, for the sync prompt and hook builders (null until one is read). */
export function currentOutwardLanguage(): OutwardSetting | null {
  if (Date.now() - checkedAt > SYNC_STALE_MS) void refreshReplyLanguage()
  return outward
}

/**
 * The prompt's block for words other people read, or '' while the setting names no language. A
 * versioned block, as the reply language's: a running session hears a change. 2026-11-22: a session
 * wrote a ticket's closing note in the user's language, the only language its prompt named.
 */
export function outwardLanguageLine(s: OutwardSetting | null): string {
  if (!s) return ''
  const rule = `Words other people read are in ${s.language}: code reviews and their descriptions, tickets and their comments, `
    + 'chat messages and mail to anyone but the user, and commit messages. Never write the user\'s own language into them and '
    + 'never translate them into it; when you show him one, quote it as written and talk about it in his language.'
    + (s.tools.length || s.commands.length ? ' Walnut refuses a listed step whose words are in another language.' : '')
  const version = `v${createHash('sha1').update(rule).digest('hex').slice(0, 8)}`
  return versionedBlock(`Language for other people, the user's setting (${version}): what colleagues and anyone outside read.`, version, rule)
}

/** Tests: forget the copy. */
export function _resetReplyLanguageForTesting(value: string | null = null, outwardSetting: OutwardSetting | null = null): void {
  cached = value
  outward = outwardSetting
  askMe = true
  realUse = false
  checkedAt = value === null ? 0 : Date.now()
  if (value !== null) readOnce = true
  inflight = null
}
