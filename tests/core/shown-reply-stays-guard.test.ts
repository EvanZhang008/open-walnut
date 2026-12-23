/**
 * A reply the person was shown is never taken out of the chat; what the session writes after it comes below it.
 *
 * 2026-12-23, the user: "it quickly show the conversaiston show like 10s and then gone, it start show some wip
 * and show tool calls ... only show after anoyher 10s of inly show working". A Stop hook (the readback check)
 * held the reply the turn had ended on, the server dropped it from every chat, and the session wrote it again.
 *
 * The class: every note a Stop hook writes after a reply. For each, all the readers that build chat rows (the
 * server's parse for the web and the Mac app, the phone's projection of it, a replica's JSONL reader) keep the
 * reply, and the web draws it as the answer of its own turn. The one note that takes a reply back is the
 * reply-language check's, and only for a reply no chat drew. The sources are read too: a new caller that drops a
 * reply from the live chat, or a new note that sends one back, fails here until it keeps the rule.
 */
import fs from 'node:fs'
import { turnAnswer } from '../../src/core/sessions/turn-answer.js'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import { saidAtEnd } from '../../src/core/sessions/turn-end-transcript.js'
import { replyFromRows, type ReplyRow } from '../../src/core/topics/topic-replies.js'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { propertiesOf } from '../helpers/source-calls.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { transcriptFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'
import { lastWordsOf, noticeOfSaid } from '../../src/core/sessions/session-request-notify.js'
import { replyLanguageKeptReason, replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { KEPT_AFTER_READBACK, READBACK_KEPT_SINCE, SENT_BACK_FOR_READBACK, HIDDEN_FROM_CHAT_MARK, sentBackReply } from '../../src/lib/hidden-from-chat.js'
import { replyWasShown } from '../../src/lib/reply-language-live.js'
import { NO_ACTION_TAG, noActionRows } from '../../src/lib/turn-end-marker.js'
import { shapeTurns } from '../../web/src/utils/turn-shape.js'

// The notes a check Walnut had until 2026-12-23 wrote into transcripts (old chats still hold them), as it wrote them.
const HELD_NOTE = `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${KEPT_AFTER_READBACK}: the user has read it. Never write it again, whole or in part, unless another note here asks for its translation. Do what this note asks, then write below it only what that adds or corrects, in a line or a few. Write no word about this note. `
const QUIET_NOTE = `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${KEPT_AFTER_READBACK}: the user has read it. Never write it again. `

const ROOT = path.resolve(__dirname, '../..')
const REPLY = 'Yes, version two. It writes only its own table, and customers read the old one.'
const ADDED = 'Checked: read the three reviews just now, none is merged.'

/** The turn as Claude Code files it: his question, the reply, the hook's note, a read, the words after it. */
function turn(reason: string, opts: { day?: string; end?: string; reply?: string } = {}): string {
  const at = (s: number) => `${opts.day ?? '2026-12-24'}T10:00:${String(s).padStart(2, '0')}.000Z`
  const line = (o: Record<string, unknown>) => JSON.stringify(o)
  const said = (uuid: string, parentUuid: string, s: number, block: unknown) => line({ type: 'assistant', uuid, parentUuid, timestamp: at(s), message: { id: `msg_${uuid}`, role: 'assistant', content: [block] } })
  return [
    line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(0), message: { role: 'user', content: 'Version two in production?' } }),
    said('a1', 'u1', 1, { type: 'text', text: opts.reply ?? REPLY }),
    line({ type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: at(2), message: { role: 'user', content: `Stop hook feedback:\n${reason}` } }),
    said('a2', 'f1', 3, { type: 'tool_use', id: 'tu_1', name: 'Bash', input: { command: 'make check' } }),
    line({ type: 'user', uuid: 'r1', parentUuid: 'a2', timestamp: at(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }] } }),
    said('a3', 'r1', 5, { type: 'text', text: opts.end ?? ADDED }),
  ].join('\n')
}

/** Every note a Stop hook may write after a reply that was shown. */
const NOTES: Record<string, string> = {
  'the readback check': `${HELD_NOTE}Walnut readback: Your reply gives a cause ("because of a lease"), and nothing was read.`,
  'the readback check, one more update': `${QUIET_NOTE}Walnut readback: one more update before the looking is done.`,
  'the readback check of a session started before 2026-12-23': `${HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${SENT_BACK_FOR_READBACK}, so the user does not see it: they read only the reply you write next.`,
  'the reply-language check, of a reply that was drawn': replyLanguageKeptReason('Talk to the user in Chinese.'),
  'the open-items check': 'Walnut: before this turn ends, you hold a request that waits for your reply.',
  'a hook of the user\'s own': 'Run the linter first.',
}

function shapes(rows: ReturnType<typeof parseSessionMessages>) {
  const clean = noActionRows(rows, false)
  return shapeTurns(rows, { isSent: (m) => !m.injected, isPerson: () => true, isCleanNoAction: (i) => clean.has(i), streaming: false })
}

describe.each(Object.entries(NOTES))('a reply stays after a note of %s', (_name, reason) => {
  it('the server\'s rows keep it, and the web draws it as an answer, the words after it as the next', () => {
    const rows = parseSessionMessages(turn(reason))
    expect(rows.filter((r) => r.text === REPLY)).toHaveLength(1)
    expect(rows.every((r) => !r.sentBack)).toBe(true)
    const answers = shapes(rows).filter((t) => t.kind === 'answered').map((t) => rows[t.answer]!.text)
    expect(answers).toEqual([REPLY, ADDED])
  })

  it('a session that adds nothing leaves it as the turn\'s answer', () => {
    const rows = parseSessionMessages(turn(reason, { end: NO_ACTION_TAG }))
    expect(shapes(rows).map((t) => [t.kind, t.answer >= 0 ? rows[t.answer]!.text : ''])).toEqual([['answered', REPLY], ['hidden', '']])
  })

  it('a replica\'s phone rows keep it, and mark where what follows begins', () => {
    const { messages } = transcriptFromJsonl('s1', turn(reason)) as { messages: Array<{ role: string; text: string; kind?: string; opensTurn?: true; afterStop?: true }> }
    expect(messages.filter((m) => m.text === REPLY)).toHaveLength(1)
    expect(messages.map((m) => [m.kind ?? m.role, !!m.opensTurn, !!m.afterStop])).toEqual([
      ['user', false, false], ['assistant', false, false], ['tool', true, true], ['assistant', false, false]])
    // Whoever hears how the turn ended hears the reply, not only the line added to it.
    // An older note asked for the whole reply again: that one alone.
    expect(lastWordsOf(messages)?.text).toBe(reason.includes(SENT_BACK_FOR_READBACK) ? ADDED : `${REPLY}\n\n${ADDED}`)
  })
})

describe('what a note may still take back', () => {
  it('a reply no chat drew: one in another language from its first words', () => {
    const english = 'The deploy went out at ten and every check passed. '.repeat(6)
    expect(replyWasShown(english, 'han')).toBe(false)
    const rows = parseSessionMessages(turn(replyLanguageStopReason('Talk to the user in Chinese.'), { reply: english }))
    expect(rows.some((r) => r.text === english)).toBe(false)
  })

  it('one that began in his language was drawn, whatever its end reads as', () => {
    const begins = '\u5bf9\uff0c\u662f\u7b2c\u4e8c\u7248\uff0c\u53ea\u5199\u81ea\u5df1\u7684\u65b0\u8868\uff0c\u5ba2\u6237\u8fd8\u662f\u8bfb\u65e7\u7684\u8868\uff0c\u4eca\u5929\u6ca1\u6709\u53d8\u5316\u3002'
    expect(replyWasShown(begins + ' Every check passed and the rollout goes on tomorrow in the next region.'.repeat(20), 'han')).toBe(true)
  })

  it('a reply the readback check held before 2026-12-23 stays out: its rewrite says all of it', () => {
    const old = NOTES['the readback check of a session started before 2026-12-23']!
    expect(sentBackReply(`Stop hook feedback:\n${old}`, '2026-12-20T10:00:00.000Z')).toBe(true)
    expect(sentBackReply(`Stop hook feedback:\n${old}`, new Date(READBACK_KEPT_SINCE).toISOString())).toBe(false)
    const rows = parseSessionMessages(turn(old, { day: '2026-12-20' }))
    expect(rows.some((r) => r.text === REPLY)).toBe(false)
  })
})

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') sources(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

const TOPIC = 'tp-aaaaaaaaaaaa'

describe('whoever sends the turn\'s answer on sends all of it', () => {
  it('the added line never takes the place of the reply', () => {
    expect(turnAnswer({ result: ADDED, answerBefore: [REPLY] })).toBe(`${REPLY}\n\n${ADDED}`)
    expect(turnAnswer({ result: '  as it is\n' })).toBe('  as it is\n')
    expect(turnAnswer({ result: REPLY, answerBefore: [REPLY] })).toBe(REPLY)
    expect(turnAnswer({})).toBe('')
  })

  it('a topic gets the reply with what was added, and only the rewrite where an older note asked for it whole', () => {
    const at = '2026-12-24T10:00:00.000Z'
    const rows = (wholeAgain: boolean): ReplyRow[] => [
      { role: 'user', text: buildWalnutMessage({ kind: 'topic', attrs: { from: 'Topic: x', about: TOPIC, title: '1 new message' }, body: 'Robin: is it version two?' }), timestamp: at },
      { role: 'assistant', text: REPLY, timestamp: at },
      { role: 'assistant', text: 'Bash', kind: 'tool', timestamp: at, opensTurn: true, afterStop: true, ...(wholeAgain ? { wholeAgain: true as const } : {}) },
      { role: 'assistant', text: ADDED, timestamp: at },
    ]
    expect(replyFromRows(rows(false), at, TOPIC).text).toBe(`${REPLY}\n\n${ADDED}`)
    expect(replyFromRows(rows(true), at, TOPIC).text).toBe(ADDED)
  })

  it('a notice keeps the last words whole and cuts the reply before them; a refusal after an answer leaves the answer', () => {
    const cut = noticeOfSaid(['The hinge is why. '.repeat(400), 'That was wrong: it is the latch.'])!
    expect(cut.text.length).toBeLessThanOrEqual(4000)
    expect(cut.text.endsWith('That was wrong: it is the latch.')).toBe(true)
    expect(cut.clipped).toBe(true)
    expect(noticeOfSaid([REPLY, 'Prompt is too long'])!.text.startsWith(REPLY)).toBe(true)
    expect(noticeOfSaid([REPLY, NO_ACTION_TAG])!.text).toBe(REPLY)
  })

  it('a wake that only ran tools leaves what was said before it', () => {
    expect(saidAtEnd([
      { role: 'user', text: 'Go' }, { role: 'assistant', text: REPLY },
      { role: 'assistant', text: 'Bash', kind: 'tool', opensTurn: true },
    ])).toEqual([REPLY])
  })
})

describe('no other way out of the chat (guard)', () => {
  const files = sources(path.join(ROOT, 'src')).map((p) => ({ rel: path.relative(ROOT, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') }))
  const using = (re: RegExp) => files.filter((f) => re.test(f.text)).map((f) => f.rel).sort()

  it('one place drops a live reply, for one check, and never a reply that was drawn', () => {
    expect(using(/\.dropSentBackReply\(/)).toEqual(['src/core/sessions/reply-sent-back.ts'])
    expect(using(/emit\(EventNames\.SESSION_REPLY_SENT_BACK/)).toEqual(['src/core/sessions/reply-sent-back.ts'])
    expect(using(/\bsendReplyBackLive\(/)).toEqual(['src/core/sessions/reply-sent-back.ts', 'src/web/routes/api-v1.ts'])
    const calls = files.find((f) => f.rel === 'src/web/routes/api-v1.ts')!.text.split('\n').filter((l) => l.includes('await sendReplyBackLive('))
    expect(calls.length).toBeGreaterThan(0)
    for (const l of calls) expect(l).toContain('!language.kept')
  })

  // 2026-12-23 review: the phone's chat put a turn's result, the added line alone, in the place of the answer.
  it('every reader of a turn end\'s result takes the whole answer, or shows none', () => {
    const NO_ANSWER: Record<string, string> = {
      'src/providers/claude-code-session.ts': 'the error text of a failed turn',
      'src/providers/session-server-client.ts': 'passes the event on',
      'src/web/session-event-sse.ts': 'a tool\'s result; the turn\'s end carries no text',
      'src/core/sessions/delivery-ledger.ts': 'the error text of a failed turn',
      'src/core/sessions/endpoint-wait.ts': 'the error text of a failed turn',
      'src/core/sessions/context-full-recovery.ts': 'the error text of a failed turn',
      'src/core/session-auto-continue.ts': 'the error text of a failed turn',
      'src/core/session-channel/host-resend.ts': 'matches a host\'s event with its resend',
      'src/core/session-hooks/derive/session.ts': 'gives both on (answerBefore beside result), with every message of the turn (replies)',
      'src/core/triage/runs.ts': 'the error text of a failed turn',
    }
    const reads = files.filter((f) => /SESSION_RESULT|'session:result'|OnTurnCompletePayload/.test(f.text)
      && /\b(?:d|r|e|data|payload|resultEvent|Payload>\))\.result\b|'session:result'>\(event\)\.result\b/.test(f.text) && !/\bturnAnswer(?:Parts)?\(/.test(f.text)).map((f) => f.rel).sort()
    expect(reads, 'read the answer with turnAnswer (core/sessions/turn-answer.ts), or list the file with why it shows none').toEqual(Object.keys(NO_ANSWER).sort())
  })

  // 2026-12-23: a Codex retry turned the half answer's own row into a notice, and a chat drew the retry in its place.
  it('no engine\'s rows turn a reply already written into another row, or name one a later row replaces', () => {
    expect(using(/\.role = 'system'|\breplacesMsgId\b/)).toEqual([])
    const web = fs.readFileSync(path.join(ROOT, 'web/src/stream/stream-reducer.ts'), 'utf8')
    expect(web).not.toMatch(/\breplaces\w*\?:/)
  })

  it('a host that quotes a turn\'s end while the server is away quotes the whole answer', () => {
    const text = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
    const quotes = text('src/providers/offline-host-core.ts').split('\n').filter((l) => /clipNoticeMessage\(/.test(l))
    expect(quotes.map((l) => l.trim())).toEqual(['lastMessage: whole ?? (lastText ? kit.clipNoticeMessage(lastText) : undefined),'])
    const quoteAnswer = propertiesOf(text('src/providers/daemon-standalone.ts'), 'quoteAnswer')
    expect(quoteAnswer).toHaveLength(1)
    expect(quoteAnswer[0]).toContain('await readKeptReplies(')
  })

  it('only the reply-language check writes a note that sends a reply back', () => {
    expect(using(/\$\{SENT_BACK_FOR_/)).toEqual(['src/core/sessions/reply-language-stop.ts'])
  })
})
