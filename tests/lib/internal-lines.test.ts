/**
 * Walnut's own line formats never show in a reply the user reads, and no text Walnut gives a session
 * tells it to write them there (src/lib/internal-lines.ts). Op answers and built-in skills must not ask
 * for FOR_USER_STATE / FOR_USER_NOW / FOR_USER_NEXT / FOR_USER_ASK lines at the end of a turn,
 * because the session then writes them in its reply. Nor may a reply show a tag such as "[v10000001]" at its start.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HELD_ELSEWHERE, splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import { LEGACY_NO_ACTION_TAG, NO_ACTION_TAG, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { shownAcpMessages } from '../../src/providers/acp-journal-projector.js'
import { transcriptRowsFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'

/** A reply that leaks the report lines: words first, then the report. */
const LEAKED = [
  '两个烤箱 timer 还在走，完成后我取出、放凉、装袋。',
  '',
  'FOR_USER_STATE: working',
  'FOR_USER_NOW: 两个烤箱 timer 在给第一炉黑麦面包计时',
  'FOR_USER_NEXT: 取出、放凉并装袋',
].join('\n')

// Every way a reply reaches a screen as text goes through these (turn-end-marker.ts is the web
// chat's, the thread cards' and the session find's).
// The server reads a session's rows here: the history every client gets (web, phone, task_history,
// search, notices), and an ACP engine's; the web chat and the thread cards read through stripTurnMarker.
const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }
const viaHistory = (t: string) => {
  const jsonl = [
    { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-11-20T01:00:00.000Z', ...base, message: { role: 'user', content: 'hi' } },
    { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-11-20T01:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: t }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n'
  return parseSessionMessages(jsonl).filter((m) => m.role === 'assistant').map((m) => m.text).join('\n')
}
const viaTail = (t: string) => {
  const line = { type: 'assistant', timestamp: '2026-11-20T01:00:01.000Z', parent_tool_use_id: null, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: t }] } }
  return transcriptRowsFromJsonl(JSON.stringify(line) + '\n').filter((m) => m.role === 'assistant').map((m) => m.text).join('\n')
}
const SHOWN: Array<[string, (t: string) => string]> = [
  ['stripInternalLines', (t) => stripInternalLines(t)],
  ['stripTurnMarker', (t) => stripTurnMarker(t)],
  ['stripTurnMarker while streaming', (t) => stripTurnMarker(t, true)],
  ['the session history (history-parse.ts)', viaHistory],
  ['an ACP engine\'s history', (t) => shownAcpMessages([{ role: 'assistant', text: t, timestamp: '2026-11-20T01:00:01.000Z' }])[0].text],
  // The phone's rows while the leader machine is away (2026-12-12: this parser gave the reply as written).
  ['the tail of a stream file (transcript-from-jsonl.ts)', viaTail],
]

describe('the text as the screen shows it leaves Walnut\'s lines out', () => {
  const leaksALine = (shown: string) => shown.split('\n').some((l) => /^\s*(?:[-*]\s+)?(?:\*\*)?FOR_USER_[A-Z]/.test(l) || /^\s*\[v[0-9a-f]{8}\]/.test(l))

  const CASES: Array<[string, string, string]> = [
    ['the status report after the words', LEAKED, LEAKED.split('\n')[0]],
    ['any field, a new one with an id included', 'Done.\n\nFOR_USER_THREAD t1: working | still on it\nFOR_USER_THREAD_NEW: working | Title | words', 'Done.'],
    ['bold or listed field names', 'Done.\n\n**FOR_USER_STATE:** working\n- FOR_USER_NOW: tests', 'Done.'],
    ['a value that wraps onto the next lines', 'Done.\nFOR_USER_ASK: pick one\n  A) keep\n    B) drop\n- C) later', 'Done.'],
    ['a version tag on a report line, a full-width colon, Windows line ends', 'Done.\r\n\r\n[v10000001] FOR_USER_STATE: working\r\nFOR_USER_NOW\uFF1A tests\r\n', 'Done.'],
    ['the Brief block, blank lines and all', 'Done.\nFOR_USER_BRIEF\n- one\n\n- two', 'Done.'],
    ['a version tag at the start of a line', '[v10000001] **进度**：好了。\n[v10000001] 第二行', '**进度**：好了。\n第二行'],
  ]
  for (const [fn, show] of SHOWN) {
    it.each(CASES)(`${fn}: %s`, (_label, text, shown) => {
      const out = show(text)
      expect(leaksALine(out)).toBe(false)
      expect(out).toBe(shown)
    })
  }

  it('keeps the session\'s words: a field line with words after it, a list explaining the fields (review, 2026-11-20)', () => {
    for (const text of [
      'Done.\nFOR_USER_STATE: working\nI also fixed the tests.',
      'The report has these fields:\n- FOR_USER_STATE: one of working or waiting\n- FOR_USER_NOW: what runs\n- Other fields are optional.',
      'Done.\nFOR_USER_ASK: pick one\n  A) keep\n\nAfter it.',
      'See:\r\n```\r\nFOR_USER_STATE: working\r\n```\r\nEnd.',
    ]) expect(stripInternalLines(text)).toBe(text)
  })

  it('the Brief block runs to the end, and Walnut\'s tag lines after it stay', () => {
    const text = `Done.\nFOR_USER_BRIEF\n- a\n\nMore prose.\n${NO_ACTION_TAG}`
    expect(stripInternalLines(text)).toBe(`Done.\n${NO_ACTION_TAG}`)
    expect(readTurnMarker(stripInternalLines(text))).toEqual({ text: 'Done.', noAction: true })
  })

  it('keeps what is not a line of the report: code, a mention in a sentence, a reply that is only the report', () => {
    const code = 'See:\n```\nFOR_USER_STATE: working\n```'
    expect(stripInternalLines(code)).toBe(code)
    const mention = 'The side question asks the FOR_USER_STATE line, not the reply.'
    expect(stripInternalLines(mention)).toBe(mention)
    // A session answering Walnut's own question: no chat shows that as a reply, and it is not cut to nothing.
    const answer = 'FOR_USER_STATE: working\nFOR_USER_NOW: tests'
    expect(stripInternalLines(answer)).toBe(answer)
    const plain = '普通的回复。\nFOR the record: fine.'
    expect(stripInternalLines(plain)).toBe(plain)
  })

  it('a tasks line before the report never prints, while it streams in too (review, 2026-11-20)', () => {
    const text = 'Answer\n<walnut-about tasks="mt-a-1"/>\nFOR_USER_STATE: a\nFOR_USER_NOW: b\nFOR_USER_NEXT: c'
    expect(stripTurnMarker(text)).toBe('Answer')
    for (let end = 1; end <= text.length; end++) {
      const live = stripTurnMarker(text.slice(0, end), true)
      expect(live.includes('<w') || live.includes('FOR_'), `at ${end}: ${live}`).toBe(false)
    }
  })

  it('the turn-end marker right after the report still folds the turn', () => {
    const text = `Nothing for you.\nFOR_USER_STATE: working\n${NO_ACTION_TAG}`
    expect(readTurnMarker(stripInternalLines(text))).toEqual({ text: 'Nothing for you.', noAction: true })
    expect(stripTurnMarker(text)).toBe('Nothing for you.')
  })

  it('while a reply streams in, the start of a field name never flashes up', () => {
    expect(stripTurnMarker('Done.\n\nFOR_USER_ST', true)).toBe('Done.')
    expect(stripTurnMarker('Done.\n\nFOR_', true)).toBe('Done.')
    // Once written, a bare field name is a line of the report too; a stray "FOR_" is kept when not streaming.
    expect(stripTurnMarker('Done.\n\nFOR_', false)).toBe('Done.\n\nFOR_')
  })

  // A line naming a thread and its state is the agent's words, whatever it says and wherever it stands: only a tag
  // line of Walnut's around such lines goes.
  const BLOCK = 'th-0a1b2c3d4e5f: answered \u00b7 posted\nth-1b2c3d4e5f60: waiting \u00b7 in review'
  const WORDS = 'Done: the report is on the board.\nIt names both delays, with their logs.'
  const HEADED = `Here is where they stand:\n\n**Thread status:**\n- ${BLOCK.replace('\n', '\n- ')}`
  const THREAD_CASES: Array<[string, string, string]> = [
    ['thread lines after the words', `${WORDS}\n\n${BLOCK}`, `${WORDS}\n\n${BLOCK}`],
    ['under a heading', HEADED, HEADED],
    ['in a tag of Walnut\'s: the tag goes', `${WORDS}\n\n<walnut-status>\n${BLOCK}\n</walnut-status>`, `${WORDS}\n\n${BLOCK}`],
  ]
  for (const [fn, show] of SHOWN) {
    it.each(THREAD_CASES)(`${fn} shows thread lines: %s`, (_label, text, shown) => expect(show(text)).toBe(shown))
  }

  it('while a reply streams in, a tag of Walnut\'s never flashes up, and thread lines show as they come', () => {
    const wrapped = `Done.\n\n<walnut-turn-status>\n${BLOCK}\n</walnut-turn-status>\n\nNext I water them.`
    let longest = 0
    for (let end = 1; end <= wrapped.length; end++) {
      const live = stripTurnMarker(wrapped.slice(0, end), true)
      expect(live.includes('<') || live.includes('walnut'), `at ${end}: ${live}`).toBe(false)
      // Nothing shown is taken back, but blank lines at the end.
      expect(live.length, `at ${end}: ${live}`).toBeGreaterThanOrEqual(longest)
      longest = live.trimEnd().length
    }
    for (let end = 1; end <= HEADED.length; end++) expect(stripTurnMarker(HEADED.slice(0, end), true), `at ${end}`).toBe(HEADED.slice(0, end))
    // The tag starts another hold takes are left to it (turn-end-marker.ts keeps them as written).
    expect(HELD_ELSEWHERE).toEqual([NO_ACTION_TAG, LEGACY_NO_ACTION_TAG])
    expect(stripTurnMarker('Done.\n<walnut-turn st', true)).toBe('Done.')
    expect(stripTurnMarker(`Done.\n${NO_ACTION_TAG}`, true)).toBe('Done.')
  })
})

// The rules as cases both clients run: the phone's port (ios-native/Walnut/Timeline/InternalLines.swift,
// WalnutTests/InternalLinesTests.swift) reads the same file, so the two never drift apart.
describe('the shared cases (tests/fixtures/internal-lines/cases.json)', () => {
  const cases: Array<{ label: string; text: string; streaming?: boolean; shown: string; mustShow?: boolean }> =
    JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/internal-lines/cases.json'), 'utf8'))
  it('has cases', () => expect(cases.length).toBeGreaterThan(20))
  it.each(cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    expect(stripInternalLines(c.text, c.streaming ?? false)).toBe(c.shown)
  })

  // Each shape marked `mustShow` is the session's own words, and shows whole on every screen.
  const mustShow = cases.filter((c) => c.mustShow)
  it('the must-show shapes are in the file, shown as written', () => {
    expect(mustShow.length).toBeGreaterThanOrEqual(24)
    for (const c of mustShow) expect(c.shown, c.label).toBe(c.text)
  })
  for (const [fn, show] of SHOWN.filter(([name]) => !name.includes('streaming'))) {
    it.each(mustShow.map((c) => [c.label, c] as const))(`${fn} shows it whole: %s`, (_label, c) => expect(show(c.text)).toBe(c.text))
  }
})

describe('no text Walnut gives a session tells it to write the report in a reply', () => {
  // The status side question and the summary ask the FOR_USER_ lines, and read them back: only
  // their files name the fields in text a session reads. Anything else says STATUS_REPORT_CHANNEL
  // (2026-11-20: task_send's and task_complete's answers and the walnut-trigger skill said
  // "FOR_USER_ASK at the end of your turn", and sessions wrote it at the end of their replies).
  const ASKS_THE_REPORT = new Set([
    'src/core/session-hooks/builtins.ts',
    'src/core/sessions/status-question.ts',
    // The same side question to a task still at work, for its words alone (2026-12-25): it asks two lines and reads them back.
    'src/core/sessions/working-status.ts',
    // The status side question's per-thread lines (2026-11-20): it asks them and reads them back.
    'src/core/sessions/status-threads.ts',
    // Its split line for a message joined only for coming right after his last one (2026-11-23).
    'src/core/sessions/status-thread-split.ts',
    // Its merge line for a held title that repeats another open thread (2026-11-23).
    'src/core/sessions/status-thread-title.ts',
    // Its rule for a line that asked the user to decide and was not written (2026-11-24).
    'src/core/sessions/status-thread-asked.ts',
    // The status side question asked again about an ask he answered on a card elsewhere (2026-12-17).
    'src/core/ask-repeat.ts',
    'src/core/ask-decision.ts',
    'src/core/same-ask-tree.ts',
    // Its part of the status side question: the asks the task handed the nodes above it (2026-12-01).
    'src/core/handed-asks.ts',
    // Its part of the status side question: the wait its lead was told, after its own trigger's turn (sameWaitQuestion).
    'src/core/org/own-turns.ts',
    'src/core/sessions/user-asks-model.ts',
    // The ACP side question's frame: "do not write FOR_USER_ lines" there.
    'src/providers/acp-session.ts',
    'src/lib/internal-lines.ts',
  ])
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.(ts|md)$/.test(e.name) ? [p] : []
  })

  it('outside the side question, no string or skill names a FOR_USER_ field', () => {
    const offenders: string[] = []
    for (const file of files('src')) {
      const rel = file.split(path.sep).join('/')
      if (ASKS_THE_REPORT.has(rel)) continue
      const md = rel.endsWith('.md')
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (!line.includes('FOR_USER_')) return
        if (md && !/FOR_USER_[A-Z]/.test(line)) return
        // A comment explains code to the people who read it; a session never reads it.
        if (!md && /^\s*(?:\/\/|\*|\/\*)/.test(line)) return
        // Any use of a field name in code (a string, a template's next line, a name built from it):
        // only the side question's files name the fields. An identifier that merely holds the
        // words (ASK_WITHDRAWN_FOR_USER_WORDS) is no field name.
        if (!md && !/(?<![A-Za-z0-9_])FOR_USER_[A-Z]/.test(line)) return
        offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`)
      })
    }
    expect(offenders).toEqual([])
  })

  // 2026-11-25 (threads_reply_tag): one line of Walnut's may be asked for in a reply, the thread's
  // card line (lib/card-tag.ts), and only by texts the experiment's switch gates
  // (tests/core/org/reply-card-prompt.test.ts proves each is silent with the switch off). A new
  // file that names the tag joins this list with what gates it, or does not name it.
  const NAMES_THE_CARD_LINE: Record<string, string> = {
    'src/lib/card-react.ts': 'reads the emoji off a card line, for the message it goes on; asks for nothing',
    'src/lib/card-tag.ts': 'the reader, and the one place the line\'s form is written (the opening line\'s too)',
    'src/lib/card-turn-blocks.ts': 'where a message with several lines is cut, so each line is read with its own words (the turn\'s end, the Stop check, the chat)',
    'src/lib/card-pairs.ts': 'which words each opening line\'s pair holds, and what is told when one goes wrong (after the turn, with the switch on or a session that kept its rule)',
    'src/lib/card-merge-line.ts': 'reads a merge line beside the reader and says why one is refused, in the reader\'s own words (card-tag.ts); asks for nothing new',
    'src/lib/card-stream.ts': 'the live card\'s reader of a reply as it streams; asks for nothing',
    'src/lib/card-open-inline.ts': 'puts an opening written inline on a line of its own before every reader reads it; asks for nothing',
    'src/lib/card-chat-pieces.ts': 'the chat\'s thread cards cut a reply where its card tags stand, through the shared readers; asks for nothing',
    'src/lib/card-lines-out.ts': 'tells which of a reply\'s hidden lines are card lines, for a client\'s hidden view; asks for nothing',
    'src/lib/card-held-line.ts': 'reads an end line still streaming as its thread\'s plain line, for the chat\'s cards only; asks for nothing',
    'src/lib/walnut-control-text.ts': 'takes the line out of words read for a person; asks for nothing',
    'src/providers/stop-unanswered-hook.ts': 'the Stop hook keeps the line whole in the shape it sends; asks for nothing',
    'src/core/peers/envelope-kit.ts': 'takes the line off the last message a notice quotes (inlined: the kit references nothing outside); asks for nothing',
    'src/core/org/thread-rules.ts': 'the card rules, in the prompt of a node that keeps Threads (session-context.ts)',
    'src/core/sessions/session-context.ts': 'TASK_THREADS_OFF_LINE: tells a task whose Threads he turned off to write no card line',
    'src/core/org/thread-capture.ts': 'the threads hint: its card sentence only with the switch on (ThreadHintState.card)',
    'src/core/org/reply-card-stop.ts': 'what is sent back when a turn ends: only with the switch on',
    'src/core/org/unnamed-answer.ts': 'reactIt: a telling of his messages still waiting gives the line to copy that marks them as asking nothing, by their ids',
    'src/core/org/thread-for-now-propose.ts': 'proposalWords: Walnut\'s read that his message\'s thread is an open one\'s subject (the status answer\'s merge line, proposeRead), told to the session with the call that joins them and its apart line',
    'src/core/org/thread-explicit-open.ts': 'chatOpenedWords: the answer to a session\'s thread_create for his chat names the new thread\'s opening line; only for a session (the route refuses from "chat" for him)',
  }
  it('only the card line\'s own files name the tag or build its form', () => {
    const naming: string[] = []
    for (const file of files('src')) {
      const rel = file.split(path.sep).join('/')
      let text = fs.readFileSync(file, 'utf8')
      // A comment is for the people who read the code; an import brings a reader in, not the form.
      if (rel.endsWith('.ts')) text = text.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l) && !/^import\s/.test(l)).join('\n')
      if (/walnut-card|\bcardTagLine\b|\bCARD_TAG_FORM\b|\bCARD_TAG_NAME\b|\bcardOpenLine\b|\bCARD_OPEN_FORM\b/.test(text)) naming.push(rel)
    }
    expect(naming.sort()).toEqual(Object.keys(NAMES_THE_CARD_LINE).sort())
  })

  // 2026-11-24: the Threads rule said "At the end of each turn the status question lists your open
  // threads and you answer one line for each", and sessions wrote those lines at the end of their
  // replies: a Claude Code session never sees that question in its own chat. Every text that asks a
  // thread's line now names STATUS_QUESTION (tests/core/sessions/status-threads-kept.test.ts).
  it('no string or skill puts a thread\'s line or the status answer at the turn\'s end', () => {
    const AT_TURN_END = /\bat the end of (?:the|this|each|every|your|its) turn\b|\bat (?:the|this|each|every|your|its) turn(?:\\?'s)? end\b|\bat (?:each|every|the|this) turn end\b/i
    const NAMES_A_LINE = /\bstatus (?:line|answer|question)|\bline for (?:it|each)\b|\bone line (?:for|per)\b|\bwhere each stands\b/i
    const offenders: string[] = []
    for (const file of files('src')) {
      const rel = file.split(path.sep).join('/')
      let text = fs.readFileSync(file, 'utf8')
      if (rel.endsWith('.ts')) {
        // A comment is for the people who read the code; a string cut over lines is one sentence.
        text = text.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n').replace(/(['"`])\s*\n\s*\+\s*\1/g, '')
      }
      for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
        if (AT_TURN_END.test(sentence) && NAMES_A_LINE.test(sentence)) offenders.push(`${rel}: ${sentence.trim().slice(0, 160)}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('a tag line of Walnut\'s around some words is never served', () => {
  // Kept, the tag starts a raw-HTML block in the markdown step, and the lines it holds read as one paragraph.
  const LINES = ['th-0a1b2c3d4e5f: done | the seed list is saved to /srv/garden/seeds.txt', 'th-1b2c3d4e5f60: needs | oak or pine for the bed edge?']
  const WORDS = 'The seed list is saved. The hedge is cut.'
  const MORE = 'The bulbs go in next week.'
  it.each([
    ['at the reply\'s end', ['<walnut-turn-status>', ...LINES, '</walnut-turn-status>']],
    ['another tag name, more words after it', ['<walnut-status>', ...LINES, '</walnut-status>', '', MORE]],
    ['an opening one that never closes', ['<walnut-turn-status>', ...LINES, MORE]],
  ] as Array<[string, string[]]>)('%s: the tag is in the hidden part, every line it holds stays', (_label, rest) => {
    const text = [WORDS, '', ...rest].join('\n')
    const served = [WORDS, '', ...rest.filter((l) => !l.startsWith('<'))].join('\n')
    const split = splitInternalLines(text)
    expect(split.text).toBe(served)
    expect(split.hidden).toBe(rest.filter((l) => l.startsWith('<')).join('\n'))
    // The chat's own strip agrees, finished and while it streams.
    for (const streaming of [false, true]) expect(stripTurnMarker(text, streaming)).toBe(served)
  })
  it.each([
    ['in a code block', ['```', '<walnut-turn-status>', ...LINES, '</walnut-turn-status>', '```']],
    ['a tag that is not Walnut\'s', ['<details>', ...LINES, '</details>']],
  ] as Array<[string, string[]]>)('%s it stays as written', (_label, rest) => {
    const text = [WORDS, '', ...rest].join('\n')
    expect(splitInternalLines(text).text).toBe(text)
  })
})
