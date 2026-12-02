/**
 * A row the engine or Walnut wrote is never the node's answer on a thread
 * (src/core/sessions/engine-error-row.ts). 2026-12-01: a lead's session was refused by the model's
 * safeguards; the CLI's error line was filed under the user's question as its answer, the
 * question read answered for hours and his card showed the error text.
 *
 * Every kind such a row comes in, as its own source writes it (texts invented, phrasings the
 * engines' own), each place that turns a row into something on a thread, and the answers already
 * stored as error lines.
 */
import { describe, it, expect } from 'vitest'
import { isEngineErrorText, isEngineRow } from '../../../src/core/sessions/engine-error-row.js'
import { CLI_ERROR_PREFIX, isCliErrorText } from '../../../src/core/sessions/cli-error-reply.js'
import { titleRefusal } from '../../../src/core/title-answer.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { answersFromRows, isReplyRow, letterAnswerOf, resendsMessage, type AnswerRow } from '../../../src/core/org/thread-answers.js'
import { turnReply } from '../../../src/core/org/thread-answered-check.js'
import { answerThreads } from '../../../src/core/org/reply-thread.js'
import { replyFromRows } from '../../../src/core/topics/topic-replies.js'
import { normalizeThreads, withoutErrorAnswer, type ThreadMessage } from '../../../src/core/org/threads-model.js'
import { resendNoteText } from '../../../src/core/sessions/safeguard-stop.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'

/** A safeguards refusal as Claude Code writes it: five paragraphs (invented model and ids). */
const REFUSAL = [
  "API Error: Lumen 3's safeguards flagged this session (https://example.com/policy). Lumen 3 has stronger safeguards, which can sometimes flag ordinary work. Claude Code can't respond to your last message with Lumen 3.",
  'Try rephrasing the request in a new session or change your model.',
  'Learn more: https://example.com/help/1',
  'Details: `[general]`',
  'Message ID: msg_00000000000000000000',
].join('\n\n')
/** Each engine error kind as its row reads (history-parse.ts puts the label on Claude Code's). */
const KINDS: Record<string, string> = {
  'safeguards refusal': `${CLI_ERROR_PREFIX}${REFUSAL}`,
  'API error': `${CLI_ERROR_PREFIX}API Error: Connection dropped (ECONNRESET)`,
  'overloaded': `${CLI_ERROR_PREFIX}API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`,
  'prompt too long': `${CLI_ERROR_PREFIX}Prompt is too long`,
  'not logged in': `${CLI_ERROR_PREFIX}Not logged in \u00b7 Please run /login`,
  'usage limit': `${CLI_ERROR_PREFIX}Claude AI usage limit reached|1795000000`,
  'credit balance': `${CLI_ERROR_PREFIX}Credit balance is too low`,
  'request timed out': `${CLI_ERROR_PREFIX}Request timed out`,
  'spend limit': `${CLI_ERROR_PREFIX}You've hit your monthly spend limit.`,
  'model limit': `${CLI_ERROR_PREFIX}You\u2019ve reached your Lumen limit.`,
  'out of usage credits': `${CLI_ERROR_PREFIX}You're out of usage credits. Switch to another model to continue.`,
  'output token maximum': `${CLI_ERROR_PREFIX}Claude's response exceeded the 32000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.`,
  'repeated 529': `${CLI_ERROR_PREFIX}Repeated 529 Overloaded errors`,
  'high load': `${CLI_ERROR_PREFIX}Lumen is experiencing high load, please use /model to switch to Sonnet`,
  'server limiting': `${CLI_ERROR_PREFIX}Server is temporarily limiting requests (not your usage limit)`,
  'token revoked': `${CLI_ERROR_PREFIX}OAuth token revoked \u00b7 Please run /login`,
  'login expired': `${CLI_ERROR_PREFIX}Login expired \u00b7 Please run /login`,
  'ACP executor error': '\u26a0\ufe0f agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT',
}

const T0 = Date.UTC(2026, 11, 1, 18, 0)
const at = (s: number) => new Date(T0 + s * 1000).toISOString()
const his = (s: number, text: string): AnswerRow => ({ role: 'user', sentBy: 'person', text, timestamp: at(s) })
const says = (s: number, text: string): AnswerRow => ({ role: 'assistant', text, timestamp: at(s) })
/** Claude Code's error reply as the projection serves it: the turn's last words, marked. */
const cliError = (s: number, text = KINDS['safeguards refusal']): AnswerRow => ({ role: 'assistant', text, timestamp: at(s), cliError: true })
const note = (s: number, text: string): AnswerRow => ({ role: 'user', sentBy: 'agent', text, timestamp: at(s) })
const note60 = (text: string) => note(60, text)
const msg = (id: string, s: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(s), text, via: 'chat', ...extra })
const QUESTION = 'Which ferry leaves the harbour first on Sunday?'
const REAL = 'The 7:10 ferry leaves first; the 8:40 one is the backup.'
const SWITCH = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: QUESTION, at: at(1), sentBy: 'person' }])

describe('the predicate: every kind of engine row', () => {
  it.each(Object.entries(KINDS))('%s is an engine row, by its text alone and by its mark', (_kind, text) => {
    expect(isEngineErrorText(text)).toBe(true)
    expect(isEngineRow({ role: 'assistant', text })).toBe(true)
    expect(isReplyRow(says(0, text))).toBe(false)
  })

  it('a row its parse marked is one, whatever it says; a system row (an interrupted turn, a notice) is one', () => {
    expect(isEngineRow({ role: 'assistant', text: 'anything at all', cliError: true })).toBe(true)
    expect(isEngineRow({ role: 'system', text: 'Turn interrupted by user.' })).toBe(true)
    expect(isEngineRow({ role: 'system', text: 'Walnut switched this session from Lumen 3 to Lumen 2.' })).toBe(true)
  })

  it('what he typed is his and Walnut\'s notes to the session are inputs: never an engine row', () => {
    expect(isEngineRow({ role: 'user', text: KINDS['API error'] })).toBe(false)
    expect(isEngineRow({ role: 'user', text: SWITCH })).toBe(false)
  })

  it('a real answer that discusses an error is a reply', () => {
    const replies = [
      'API Error: 529 means the provider was overloaded; I retried twice and the build passed.',
      'Error handling in the parser now keeps the line it failed on, so the log shows where it stopped.\n\nThe tests cover both cases.',
      `He saw "${CLI_ERROR_PREFIX}Prompt is too long" in the chat: Walnut compacted it and resent his message.`,
      'Prompt is too long was the cause, so I compacted the session.',
      `${CLI_ERROR_PREFIX}Request timed out on the upload page twice; I raised the client timeout and it passes now.`,
      `${CLI_ERROR_PREFIX}You've hit your goal for the week: all four ferries are booked.`,
      'This model is overloaded, the dashboard says, so I moved the batch to the night window.',
      'The adapter wrote this as its last line:\n\u26a0 agent executor error: Error 400, Message: bad key, Status: INVALID_ARGUMENT\nI rotated the key and it runs again.',
    ]
    for (const text of replies) {
      expect(isEngineErrorText(text), text).toBe(false)
      expect(isReplyRow(says(0, text)), text).toBe(true)
    }
  })

})

describe('the CLI\'s own lines, and sentences that only open like them', () => {
  /** One line per phrasing added 2026-12-02, as Claude Code prints it (model names invented). */
  const LINES = [
    'Request timed out', 'Request timed out.', 'Repeated 529 Overloaded errors',
    'Lumen is experiencing high load, please use /model to switch to Sonnet', 'Lumen is experiencing high load. Switch to Sonnet.',
    'Server is temporarily limiting requests (not your usage limit)',
    'OAuth token revoked \u00b7 Please run /login', 'Login expired \u00b7 Run /login to sign in again, or re-authenticate your profile',
    'Login reached its time limit \u00b7 Please run /login', 'Your account does not have access to Claude Code. Please run /login.',
    "You've hit your monthly spend limit.", 'You\u2019ve reached your Lumen limit.', "You've hit your team's shared budget. Switch to another model to continue.",
    "You've hit your limit \u00b7 resets 5pm", "You're out of usage credits. Switch to another model to continue.", "You're out of extra usage",
    "Claude's response exceeded the 32000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.",
    // The CLI's lines that say one more sentence after the error (review round 3).
    'Request timed out. Check your internet connection and proxy settings', "You're out of usage credits. /model to switch models.",
    'OAuth token revoked. Please log in again or contact your administrator', 'Credit limit reached',
  ]
  /** Real sentences (titles, replies) that open the same way (review 2026-12-02). */
  const SENTENCES = [
    'Login expired for the VPN; please sign in again', "You've hit your limit on retries, so I stopped",
    'Server is temporarily limiting requests from your IP', 'Opus is experiencing high load, so I used Sonnet',
    "You've reached your budget for the trip planning", "You're out of usage this month on the free plan",
    'Request timed out on the staging box, retried', "Claude's response exceeded the 32000 output token maximum",
    'Request timed out. I retried it and the second try passed', 'Credit limit reached on the test card, as the plan expects',
    'OAuth token revoked. I made a new one and the sync runs again', "You're out of usage credits. I moved the job to the other account",
  ]
  it.each(LINES)('%s is the CLI\'s line', (line) => {
    expect(isCliErrorText(line)).toBe(true)
    expect(isEngineErrorText(`${CLI_ERROR_PREFIX}${line}`)).toBe(true)
    expect(titleRefusal(line)).toBe('cli_error')
  })
  it.each(SENTENCES)('%s is a sentence, never an error line, and a title', (text) => {
    expect(isCliErrorText(text)).toBe(false)
    expect(isEngineErrorText(`${CLI_ERROR_PREFIX}${text}`)).toBe(false)
    expect(titleRefusal(text)).not.toBe('cli_error')
  })
})

describe('every place that turns a row into something on a thread skips it', () => {
  const finished = at(600)

  it('the answer filed under his message: none after an error turn; the next words after the model switch are filed', () => {
    const m = [msg('tm-1', 1, QUESTION)]
    expect(answersFromRows(m, [his(1, QUESTION), cliError(20)], { wholeUntil: finished }).size).toBe(0)
    const got = answersFromRows(m, [his(1, QUESTION), cliError(20), note(30, SWITCH), says(60, REAL)], { wholeUntil: finished })
    expect(got.get('tm-1')?.text).toBe(REAL)
    // An older parse kept the row unmarked, with its label: the same.
    expect(answersFromRows(m, [his(1, QUESTION), says(20, KINDS['prompt too long'])], { wholeUntil: finished }).size).toBe(0)
  })

  it('the turn that holds the error ends there: a later turn\'s words never answer him through it (review 2026-12-02)', () => {
    const m = [msg('tm-1', 1, QUESTION)]
    const tool = (t: number): AnswerRow => ({ role: 'assistant', kind: 'tool', text: 'Bash', timestamp: at(t) })
    const alert = note(40, '<walnut-message kind="notification" from="Walnut" outcome="stopped" note="automated Walnut status notice">\nYour subtask stopped.\n</walnut-message>')
    const cut = [his(1, QUESTION), says(5, 'Let me check the timetable.'), tool(6), cliError(20), alert, says(50, 'Noted: the disk task finished and freed 40 GB.')]
    expect(answersFromRows(m, cut, { wholeUntil: finished }).size).toBe(0)
    // The same cut, then Walnut resends his message: the resent turn answers it, as its own turn.
    const got = answersFromRows(m, [...cut, note(60, SWITCH), says(70, REAL)], { wholeUntil: finished })
    expect(got.get('tm-1')?.text).toBe(REAL)
    // Words the turn ended on before the error are its answer.
    expect(answersFromRows(m, [his(1, QUESTION), says(5, REAL), cliError(20), alert, says(50, 'Noted.')], { wholeUntil: finished }).get('tm-1')?.text).toBe(REAL)
    // The error is never the start of one: nothing follows it but an unrelated turn.
    expect(answersFromRows(m, [his(1, QUESTION), cliError(20), alert, says(50, 'Noted: the disk task finished.')], { wholeUntil: finished }).size).toBe(0)
  })

  it('a resend hands his message again only when one of its items is his words', () => {
    expect(resendsMessage(note(60, SWITCH), { text: QUESTION, via: 'chat' })).toBe(true)
    expect(resendsMessage(note(60, SWITCH), { text: 'Which ferry?', via: 'chat' })).toBe(false)
    expect(resendsMessage(his(60, QUESTION), { text: QUESTION, via: 'chat' })).toBe(false)
    expect(resendsMessage(note(60, `Walnut compacted this conversation. ${QUESTION}`), { text: QUESTION, via: 'chat' })).toBe(false)
  })

  it('a real resend: each item is the queue row, his words with their hints and any context block in front', () => {
    const hinted = composeHinted(QUESTION, { before: [], after: [renderHintBlock('threads', 'Walnut filed this message in thread th-000000000001.')] })
    const banner = `[Conversation context]\nEarlier lines of the chat.\n[/Conversation context]\n\n${hinted}`
    for (const owed of [hinted, banner]) {
      const note = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: owed, at: at(1), sentBy: 'person' }])
      expect(resendsMessage({ role: 'user', text: note, timestamp: at(60) }, { text: QUESTION, via: 'chat' })).toBe(true)
      const got = answersFromRows([msg('tm-1', 1, QUESTION)], [his(1, QUESTION), cliError(20), note60(note), says(70, REAL)], { wholeUntil: finished })
      expect(got.get('tm-1')?.text).toBe(REAL)
    }
  })

  it('two messages of his that open alike for more than the compared opening: a resend of one never answers the other', () => {
    const opening = 'About the harbour timetable for the long weekend, with the extra boats the council added in spring and the shuttle from the station that meets the first and the last ferry of each day: '
    expect(opening.length).toBeGreaterThan(160)
    const a = `${opening}which boat leaves first on Saturday?`
    const b = `${opening}which boat comes back last on Monday?`
    const note = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: b, at: at(30), sentBy: 'person' }])
    const rows = [his(1, a), cliError(10), his(30, b), cliError(40), note60(note), says(70, REAL)]
    const got = answersFromRows([msg('tm-a', 1, a), msg('tm-b', 30, b)], rows, { wholeUntil: finished })
    expect(got.get('tm-b')?.text).toBe(REAL)
    expect(got.has('tm-a')).toBe(false)
    // A resend item cut to the note's budget still hands his message on, by its opening.
    const cut = resendNoteText('Lumen 3', 'Lumen 2', 2, undefined, [{ text: b + 'x'.repeat(130_000), at: at(30), sentBy: 'person' }])
    expect(resendsMessage(note60(cut), { text: b + 'x'.repeat(130_000), via: 'chat' })).toBe(true)
  })

  it('the answered check: a turn that ended on an error line answered nothing, never an older turn\'s words', () => {
    const rows = [says(0, 'An earlier answer about the tide tables, long enough to judge.'), his(1, QUESTION), cliError(20)]
    expect(turnReply(rows, T0 + 25_000)).toBe(-1)
    expect(turnReply([...rows, note(30, SWITCH), says(60, REAL)], T0 + 65_000)).toBe(4)
  })

  it('a reply\'s thread line: the error row carries no thread', () => {
    const rows = [{ role: 'user', text: QUESTION, t: 'th-1' }, { role: 'assistant', text: KINDS['safeguards refusal'], cliError: true as const }]
    expect(answerThreads(rows, (r) => (r as { t?: string }).t).size).toBe(0)
  })

  it('a topic post: the error line is not the member\'s words', () => {
    const wake = buildWalnutMessage({ kind: 'topic', attrs: { from: 'Topic: x', about: 'tp-aaaaaaaaaaaa', title: '1 new message' }, body: 'Robin: where are we?' })
    const since = at(0)
    const reply = replyFromRows([{ role: 'user', text: wake, timestamp: at(1) }, cliError(5)], since, 'tp-aaaaaaaaaaaa')
    expect(reply.text).toBe('')
    expect(reply.spoke).toBe(false)
  })

  it('a letter note\'s answer: an agent turn that is an error line is skipped', () => {
    const turns = [
      { from: 'human' as const, text: QUESTION, at: T0 + 1000 },
      { from: 'agent' as const, text: KINDS['API error'], at: T0 + 2000 },
      { from: 'agent' as const, text: REAL, at: T0 + 3000 },
    ]
    expect(letterAnswerOf({ at: at(1), text: QUESTION }, turns)?.text).toBe(REAL)
  })
})

describe('an answer already stored as an error line reads as none', () => {
  it('the file store\'s read drops it and keeps a real one; the database store asks the same function', () => {
    const file = normalizeThreads({ threads: [{ id: 'th-1', title: 'Ferry', state: 'answered', createdAt: at(1), updatedAt: at(20), messages: [
      msg('tm-1', 1, QUESTION, { answer: { text: KINDS['safeguards refusal'], at: at(20), sid: 'sid-1' } }),
      msg('tm-2', 100, 'And on Monday?', { answer: { text: REAL, at: at(120) } }),
    ] }] }, 'node-1')
    const [a, b] = file.threads[0].messages
    expect(a.answer).toBeUndefined()
    expect(a.text).toBe(QUESTION)
    expect(b.answer?.text).toBe(REAL)
    const kept = msg('tm-3', 1, QUESTION, { answer: { text: REAL, at: at(2) } })
    expect(withoutErrorAnswer(kept)).toBe(kept)
  })
})
