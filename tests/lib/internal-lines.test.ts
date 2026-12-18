/**
 * Walnut's own line formats never show in a reply the user reads, and no text Walnut gives a session
 * tells it to write them there (src/lib/internal-lines.ts; 2026-11-20: replies of several tasks ended
 * with "FOR_USER_STATE: working" / FOR_USER_NOW / FOR_USER_NEXT after op answers and a built-in skill
 * told them to write FOR_USER_ASK "at the end of your turn"; 2026-11-19: "[v16908844]" in front of replies).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { HELD_ELSEWHERE, sentenceCount, splitInternalLines, stripInternalLines, threadLineForm } from '../../src/lib/internal-lines.js'
import { LEGACY_NO_ACTION_TAG, NO_ACTION_TAG, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { shownAcpMessages } from '../../src/providers/acp-journal-projector.js'
import { transcriptRowsFromJsonl } from '../../src/core/sessions/transcript-from-jsonl.js'

/** The reply in the screenshot of 2026-11-20 (mulhj6ie-48d5), in its shape: words, then the report. */
const LEAKED = [
  '两个子 agent 还在跑，完成后我核对、评审、上线。',
  '',
  'FOR_USER_STATE: working',
  'FOR_USER_NOW: 两个子 agent 在实现第一阶段收尾',
  'FOR_USER_NEXT: 核对、评审并上线',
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
    ['a version tag on a report line, a full-width colon, Windows line ends', 'Done.\r\n\r\n[v16908844] FOR_USER_STATE: working\r\nFOR_USER_NOW\uFF1A tests\r\n', 'Done.'],
    ['the Brief block, blank lines and all', 'Done.\nFOR_USER_BRIEF\n- one\n\n- two', 'Done.'],
    ['a version tag at the start of a line', '[v16908844] **进度**：好了。\n[v16908844] 第二行', '**进度**：好了。\n第二行'],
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

  // 2026-11-24: replies ended with one line per open thread. Every screen leaves that block out when
  // it is strictly the reply's end, unless the words before it are one sentence or none, or lead into
  // it: then the list is the answer (he asked). Precision first (review, 2026-11-25).
  const BLOCK = 'th-0a1b2c3d4e5f: answered \u00b7 posted\nth-1b2c3d4e5f60: waiting \u00b7 in review'
  const WORDS = 'Done: the report is on the board.\nIt names both delays, with their logs.'
  const ANSWER = `Here is where they stand:\n\n**Thread status:**\n- ${BLOCK.replace('\n', '\n- ')}`
  const THREAD_CASES: Array<[string, string, string]> = [
    ['thread lines after the words go', `${WORDS}\n\n${BLOCK}`, WORDS],
    ['under a heading, in a made-up tag', `${WORDS}\n\n**Thread status:**\n<walnut-status>\n${BLOCK}\n</walnut-status>`, WORDS],
    ['one lead-in line, a heading and the list: the list is the answer', ANSWER, ANSWER],
    ['one sentence, then the block: kept too', `Done.\n\n${BLOCK}`, `Done.\n\n${BLOCK}`],
  ]
  for (const [fn, show] of SHOWN) {
    it.each(THREAD_CASES)(`${fn}: %s`, (_label, text, shown) => expect(show(text)).toBe(shown))
  }

  it('while a reply streams in, a thread block after the words never flashes up, and a list that is the answer always shows', () => {
    const ONE_LINE = 'Done: the report is on the board. It names both delays.'
    // "Thread status:", items whose state is said in free words ("tests are running", "waits for one
    // approval"), then one with a known state.
    const ITEMS = '\u7ebf\u7a0b\u72b6\u6001\uff1a\n- th-0a1b2c3d4e5f\uff08Fence review\uff09\uff1a\u5728\u8dd1\u6d4b\u8bd5\n- th-1b2c3d4e5f60 (Seed list): waits for one approval\n- th-2c3d4e5f6071: answered \u00b7 posted'
    for (const [words, hidden] of [
      [WORDS, `${WORDS}\n\n${BLOCK}`],
      // Two sentences on one line; a tag the session made up around the lines after one sentence;
      // free-word items under a heading (2026-11-25, the 834 real replies).
      [ONE_LINE, `${ONE_LINE}\n\n${BLOCK}`],
      ['Done.', `Done.\n\n<walnut-turn-status>\n${BLOCK}\n</walnut-turn-status>`],
      [ONE_LINE, `${ONE_LINE}\n\n${ITEMS}`],
    ]) {
      for (let end = words.length; end <= hidden.length; end++) {
        expect(stripTurnMarker(hidden.slice(0, end), true).replace(/\s+$/, ''), `at ${end}: ${hidden.slice(0, end)}`).toBe(words)
      }
      expect(stripTurnMarker(hidden)).toBe(words)
    }
    // The tag starts another hold takes are left to it (turn-end-marker.ts keeps them as written).
    expect(HELD_ELSEWHERE).toEqual([NO_ACTION_TAG, LEGACY_NO_ACTION_TAG])
    expect(stripTurnMarker(`${ONE_LINE}\n<walnut-turn st`, true)).toBe(ONE_LINE)
    expect(stripTurnMarker(`${ONE_LINE}\n${NO_ACTION_TAG}`, true)).toBe(ONE_LINE)
    for (let end = 1; end <= ANSWER.length; end++) {
      const text = ANSWER.slice(0, end)
      expect(stripTurnMarker(text, true), `at ${end}`).toBe(text)
    }
  })
})

// The rules as cases both clients run: the phone's port (ios-native/Walnut/Timeline/InternalLines.swift,
// WalnutTests/InternalLinesTests.swift) reads the same file, so the two never drift apart.
describe('sentences, not lines (sentenceCount)', () => {
  // 2026-11-25: on 834 real replies, 149 kept their block when lines were counted: a real answer is
  // often one line of several sentences. A version, a file and line, a time or a URL never end one.
  it.each([
    ['no words', [], 0],
    ['a lead-in ending in a colon', ['Here is where they stand:'], 1],
    ['one sentence', ['Done.'], 1],
    ['words with no end', ['Still on it'], 1],
    ['two sentences', ['Done. Shipped.'], 2],
    ['a sentence and a lead-in', ['Done. Here they are:'], 2],
    // "Is live. Waiting for review": a full-width end, then more words.
    ['a Chinese sentence end, then more words (escaped)', ['\u5df2\u4e0a\u7ebf\u3002\u7b49\u8bc4\u5ba1'], 2],
    ['a version, a file and line, a time and a URL in one sentence', ['Shipped 1.0.267.0; x.test.ts:242 passed at 19:14Z (https://example.com/run?id=7).'], 1],
    ['two lines', ['one', 'two'], 2],
  ] as Array<[string, string[], number]>)('%s', (_label, lines, n) => expect(sentenceCount(lines)).toBe(n))
})

describe('the shared cases (tests/fixtures/internal-lines/cases.json)', () => {
  const cases: Array<{ label: string; text: string; streaming?: boolean; shown: string; mustShow?: boolean }> =
    JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/internal-lines/cases.json'), 'utf8'))
  it('has cases', () => expect(cases.length).toBeGreaterThan(20))
  it.each(cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    expect(stripInternalLines(c.text, c.streaming ?? false)).toBe(c.shown)
  })

  // Precision first (review of 2026-11-25: a filter that hid his content). Each shape here is the
  // session's own words and shows whole on every screen. A change that widens the filter keeps every
  // one; a new false positive adds its shape to the file and to this list, never takes one out.
  const MUST_SHOW = [
    'kept: a field line with words after it',
    'kept: a list explaining the fields',
    'kept: a wrapped value with words after it',
    'kept: a field in a fenced block, Windows line ends',
    'kept: a field in a fenced block at the end',
    'kept: a mention in a sentence',
    'a reply that is only a list of his threads stays: he asked where they stand',
    'a thread named in a sentence, and lines in a code block, stay',
    'thread lines with the session\'s words after them stay',
    'the exception: one lead-in line, then the list: the list is the answer and stays',
    'the exception: a lead-in line, a heading and the list stay',
    'the exception: the list alone stays',
    'one item with free words alone is no thread line: it stays',
    'items naming a thread with no colon after the id stay',
    'must show: a lead-in ending in a colon keeps the list, after other sentences too',
    'must show: free-word items with no heading, tag or known state are content',
    'must show: a list item after a thread line ends the block (escaped)',
    'must show: a numbered item after a thread line ends the block (escaped)',
    'must show: a bold item after a closed thread asks him something',
    'must show: a paragraph indented under a bare thread line',
    'must show: a table row is never a thread line (escaped)',
    'must show: a quote is never a thread line (escaped)',
    'must show: a sentence that names a thread in brackets is prose (escaped)',
    'must show: a sentence that names a thread in brackets is prose',
    'must show: a list of thread ids written as content (escaped)',
    'must show: the list he asked for after two sentences and a lead-in (escaped)',
    'must show: the list after sentences that name the threads (escaped)',
    'must show: "as follows" before a heading and the list (escaped)',
    'must show: a block with a link the reply keeps nowhere else',
    'must show: a block with a path the reply keeps nowhere else',
    'must show: thread lines at the end of a longer list',
    'full-width digits are no list mark: the lines stay',
    // A line that waits on him, and proof that is no URL or path (review 2026-11-25, round 2).
    'must show: a decision of his on a waiting thread, in a made-up tag (escaped)',
    'must show: a line in needs that asks him to answer (escaped)',
    'must show: news he must answer on a new thread (escaped)',
    'must show: a line in needs',
    'must show: a tag whose state is needs',
    'must show: a review that waits for him, under a heading (escaped)',
    'must show: "for your review" in a thread line',
    'must show: "your call" in a thread line',
    'must show: a question in a thread line',
    'must show: a letter link the reply keeps nowhere else (escaped)',
    'must show: a bare letter id the reply keeps nowhere else',
    'must show: a task ref the reply keeps nowhere else',
    'must show: a relative image the reply keeps nowhere else',
    // A thread's card line (lib/card-tag.ts, 2026-11-25) goes only as a line of its own outside code.
    'must show: a card line quoted in a code block',
    'must show: a card line quoted in a block that never closed',
    'must show: a card line named in a sentence',
    'must show: an opening line named in a sentence, in inline code (bare, it is an opening there: tests/lib/card-open-inline.test.ts)',
    'must show: a card line in an indented block',
    'must show: a tag of another name',
    'streaming: a card line coming in on a line indented four spaces shows, as code',
    'streaming: a card line coming in after a tab shows, as code',
    // 2026-12-05 review: the phone finds the last line end literally.
    'must show: a sentence starting with the tag name, then a line end and a combining mark, streaming (the phone finds the line end literally)',
  ]
  it('every must-show shape is still in the file, marked, and shown as written', () => {
    const marked = cases.filter((c) => c.mustShow)
    expect(marked.map((c) => c.label).sort()).toEqual([...MUST_SHOW].sort())
    for (const c of marked) expect(c.shown, c.label).toBe(c.text)
  })
  // A block that stays in a tag a session made up: every screen is served it without the tag's own
  // lines, which ran its lines together (StripOptions keptBlockWrappers, 2026-12-14); every word stays.
  const WRAPPED = new Set(['must show: a decision of his on a waiting thread, in a made-up tag (escaped)'])
  const WRAPPER_LINE = /^<\/?walnut-turn-status>$/u
  const finished = SHOWN.filter(([fn]) => !fn.includes('streaming'))
  for (const [fn, show] of finished) {
    it.each(cases.filter((c) => c.mustShow).map((c) => [c.label, c] as const))(`${fn} shows it whole: %s`, (_label, c) => {
      const drawn = fn !== 'stripInternalLines' && WRAPPED.has(c.label) ? c.text.split('\n').filter((l) => !WRAPPER_LINE.test(l)).join('\n') : c.text
      expect(show(c.text)).toBe(drawn)
    })
  }
  it('the made-up tags that go are in the file, around a block that stays', () => {
    for (const label of WRAPPED) expect(cases.find((c) => c.label === label)?.text.split('\n').filter((l) => WRAPPER_LINE.test(l))).toHaveLength(2)
  })
})

describe('no text Walnut gives a session tells it to write the report in a reply', () => {
  // The status side question and the summary ask the FOR_USER_ lines, and read them back: only
  // their files name the fields in text a session reads. Anything else says STATUS_REPORT_CHANNEL
  // (2026-11-20: task_send's and task_complete's answers and the walnut-trigger skill said
  // "FOR_USER_ASK at the end of your turn", and sessions wrote it at the end of their replies).
  const ASKS_THE_REPORT = new Set([
    'src/core/session-hooks/builtins.ts',
    'src/core/sessions/status-question.ts',
    // The status side question's per-thread lines (2026-11-20): it asks them and reads them back.
    'src/core/sessions/status-threads.ts',
    // Its split line for a message joined only for coming right after his last one (2026-11-23).
    'src/core/sessions/status-thread-split.ts',
    // Its merge line for a held title that repeats another open thread (2026-11-23).
    'src/core/sessions/status-thread-title.ts',
    // Its rule for a line that asked the user to decide and was not written (2026-11-24).
    'src/core/sessions/status-thread-asked.ts',
    // The status side question asked again about an ask the user could not read (2026-11-21).
    'src/core/sessions/unclear-ask.ts',
    // The status side question asked again about an ask he answered on a card elsewhere (2026-12-17).
    'src/core/ask-repeat.ts',
    'src/core/ask-decision.ts',
    'src/core/same-ask-tree.ts',
    // Its part of the status side question: the asks the task handed the nodes above it (2026-12-01).
    'src/core/handed-asks.ts',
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
    'src/lib/card-tag.ts': 'the reader, and the one place the line\'s form is written (the opening line\'s too)',
    'src/lib/card-pairs.ts': 'which words each opening line\'s pair holds, and what is told when one goes wrong (after the turn, with the switch on or a session that kept its rule)',
    'src/lib/card-merge-line.ts': 'reads a merge line beside the reader and says why one is refused, in the reader\'s own words (card-tag.ts); asks for nothing new',
    'src/lib/card-stream.ts': 'the live card\'s reader of a reply as it streams; asks for nothing',
    'src/lib/card-open-inline.ts': 'puts an opening written inline on a line of its own before every reader reads it; asks for nothing',
    'src/lib/card-chat-pieces.ts': 'the chat\'s thread cards cut a reply where its card tags stand, through the shared readers; asks for nothing',
    'src/lib/card-lines-out.ts': 'tells which of a reply\'s hidden lines are card lines, for a client\'s hidden view; asks for nothing',
    'src/lib/card-held-line.ts': 'reads an end line still streaming as its thread\'s plain line, for the chat\'s cards only; asks for nothing',
    'src/lib/walnut-control-text.ts': 'takes the line out of words read for a person; asks for nothing',
    'src/providers/stop-unanswered-hook.ts': 'the Stop hook keeps the line whole in the shape it sends; asks for nothing',
    'src/providers/readback-guard-hook.ts': 'the readback check finds a card line that waits on the user in a reply it checks (a decision put to him); asks for nothing',
    'src/core/peers/envelope-kit.ts': 'takes the line off the last message a notice quotes (inlined: the kit references nothing outside); asks for nothing',
    'src/core/org/thread-rules.ts': 'THREADS_TAG_RULE: in a prompt only with the switch on (session-context.ts)',
    'src/core/sessions/session-context.ts': 'TASK_THREADS_OFF_LINE: tells a task whose Threads he turned off to write no card line',
    'src/core/org/thread-capture.ts': 'the threads hint: its card sentence only with the switch on (ThreadHintState.card)',
    'src/core/org/reply-card-stop.ts': 'what is sent back when a turn ends: only with the switch on',
    'src/core/org/card-stop-for-now.ts': 'the Stop check\'s words for a thread Walnut opened for his message (reply-card-stop.ts CARD_STOP_LINES.forNow, moved out of it): only with the switch on',
    'src/core/org/thread-for-now-propose.ts': 'proposalWords: the turn-end judge\'s SAME told to the session with its merge line and its apart line; only with threads_reply_tag on (the turn end that runs the judge is the card lines\' own, reply-card.ts) and threads_one_matter on (settleForNow returns at once with it off)',
    'src/core/org/thread-explicit-open.ts': 'chatOpenedWords: the answer to a session\'s thread_create for his chat names the new thread\'s opening line; only with threads_explicit_open on (the route refuses from "chat" with it off)',
    'src/core/org/threads-held.ts': 'createdAnswer: how to join a new thread to an open one; the card line only with the switch on (its `line` argument, tagsReplies), thread_update otherwise',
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

describe('a thread block the keep rules leave in a reply is served as lines, its made-up tag taken out (2026-12-14)', () => {
  // Made-up replies: the words, then a status block in a tag a session made up. It stays: it holds a
  // path the words do not, or it is the whole reply. Kept, its tag started a raw-HTML block in the
  // markdown step and its lines read as one paragraph.
  const A = 'th-0a1b2c3d4e5f'
  const B = 'th-1b2c3d4e5f60'
  const PATH_LINE = `${A}: done | the seed list is saved to /srv/garden/seeds.txt | known`
  const PLAIN_LINE = `${B}: done | the hedge is cut | known`
  const wrapped = (lines: string[], tag = 'walnut-turn-status') => [`<${tag}>`, ...lines, `</${tag}>`]
  const WORDS = 'The seed list is saved. The hedge is cut.'
  const replies: Array<[string, string, string]> = [
    ['a kept block with a path, in a made-up tag', [WORDS, '', ...wrapped([PATH_LINE, PLAIN_LINE])].join('\n'), [WORDS, '', PATH_LINE, PLAIN_LINE].join('\n')],
    ['a kept block with a path, no tag', [WORDS, '', PATH_LINE, PLAIN_LINE].join('\n'), [WORDS, '', PATH_LINE, PLAIN_LINE].join('\n')],
    ['a reply that is only a block, in a made-up tag', wrapped([PLAIN_LINE, PATH_LINE]).join('\n'), [PLAIN_LINE, PATH_LINE].join('\n')],
    ['a reply that is only a block, another tag name', wrapped([PLAIN_LINE, PATH_LINE], 'walnut-status').join('\n'), [PLAIN_LINE, PATH_LINE].join('\n')],
    ['a reply that is only a block, no tag', [PLAIN_LINE, PATH_LINE].join('\n'), [PLAIN_LINE, PATH_LINE].join('\n')],
  ]
  it.each(replies)('%s: served with no tag of Walnut\'s, one status line per line, the tag in the hidden part', (_label, text, served) => {
    const split = splitInternalLines(text)
    expect(split.text).toBe(served)
    expect(split.text).not.toMatch(/<\/?walnut-/u)
    for (const line of [PATH_LINE, PLAIN_LINE]) expect(split.text.split('\n')).toContain(line)
    expect(split.hidden ?? '').toBe(text.split('\n').filter((l) => l.startsWith('<')).join('\n'))
    // The chat's own strip agrees, finished and while it streams.
    expect(stripTurnMarker(text)).toBe(served)
  })
  it('the shared strip both clients run keeps the tag, as the phone does (its default)', () => {
    expect(stripInternalLines(replies[0][1])).toBe(replies[0][1])
  })
  it('a block that goes takes its tag with it, as before', () => {
    const text = [WORDS, '', ...wrapped([PLAIN_LINE])].join('\n')
    expect(splitInternalLines(text)).toEqual({ text: WORDS, hidden: wrapped([PLAIN_LINE]).join('\n') })
  })
  it('a tag in a code block stays as written', () => {
    const text = [WORDS, '', '```', ...wrapped([PATH_LINE]), '```'].join('\n')
    expect(splitInternalLines(text).text).toBe(text)
  })
  // 2026-12-15 review: a block with more words after it is no block of the reply's end, so no keep rule
  // ran and its tag stayed as text. Its pair goes all the same, the list switch off or on; its lines stay.
  const MORE = 'The bulbs go in next week.'
  it.each([
    ['a block that waits on him', [`${A}: needs | oak or pine for the bed edge? | known`]],
    ['a block with a path', [PATH_LINE, PLAIN_LINE]],
    ['a block in a tag of another name', [PLAIN_LINE], 'walnut-status'],
  ] as Array<[string, string[], string?]>)('%s, with more words after it: served with no tag of Walnut\'s, the list switch off or on', (_label, lines, tag) => {
    const text = [WORDS, '', ...wrapped(lines, tag), '', MORE].join('\n')
    for (const listHidden of [false, true]) {
      for (const served of [splitInternalLines(text, listHidden).text, stripTurnMarker(text, false, listHidden), stripTurnMarker(text, true, listHidden)]) {
        expect(served, `list ${listHidden}`).not.toMatch(/<\/?walnut-/u)
        expect(served.split('\n')[0]).toBe(WORDS)
        expect(served.split('\n').at(-1)).toBe(MORE)
      }
      expect(splitInternalLines(text, listHidden).hidden ?? '', `list ${listHidden}`).toContain(`<${tag ?? 'walnut-turn-status'}>`)
    }
    // With the list switch off, every line of the block stays as written.
    for (const line of lines) expect(splitInternalLines(text).text.split('\n')).toContain(line)
  })
  // 2026-12-15 QA: a kept list in a tag the session made up (`<thread-status>`): kept, the tag opened a raw-HTML
  // block and its lines read as one paragraph. Its pair goes, the switch off or on; every line stays a line.
  it('a kept list in a tag a session made up is served without the tag, one line per line', () => {
    const made = (lines: string[]) => [WORDS, '', '<thread-status>', ...lines, '</thread-status>']
    const text = made([PATH_LINE, PLAIN_LINE]).join('\n')
    expect(splitInternalLines(text).text).toBe([WORDS, '', PATH_LINE, PLAIN_LINE].join('\n'))
    expect(splitInternalLines(text, true).text).toBe([WORDS, '', PATH_NO_ID].join('\n'))
    for (const listHidden of [false, true]) expect(stripTurnMarker(text, false, listHidden)).not.toMatch(/thread-status/u)
    // Its tag lines are thread lines for the chat's closed line.
    expect(threadLineForm('<thread-status>')).toBe('wrapper')
    expect(threadLineForm('</thread-status>')).toBe('wrapper')
    // A tag of HTML, or a made-up pair around words with no thread line, stays as written.
    for (const kept of [[WORDS, '<details>', PLAIN_LINE, '</details>'], [WORDS, '<garden-note>', 'The beds are dug.', '</garden-note>']]) {
      expect(splitInternalLines(kept.join('\n')).text).toBe(kept.join('\n'))
    }
  })
  it('an opening tag line with no closing one stays where it is, as before', () => {
    const text = [WORDS, '<walnut-turn-status>', MORE].join('\n')
    expect(splitInternalLines(text).text).toBe(text)
  })
  // With threads_list_hidden on too: the list rule keeps a list line with proof the words lack (or every
  // line of a reply that is only the list) as words (no id, state word, separator or known), and what it
  // keeps holds the tag's pair open, so the tag would stay with it. The served text drops it all the same.
  const PATH_NO_ID = 'the seed list is saved to /srv/garden/seeds.txt'
  const PLAIN_NO_ID = 'the hedge is cut'
  it.each([
    ['a kept block with a path', [WORDS, '', ...wrapped([PATH_LINE, PLAIN_LINE])].join('\n'), [WORDS, '', PATH_NO_ID].join('\n')],
    ['a reply that is only a block', wrapped([PLAIN_LINE, PATH_LINE]).join('\n'), [PLAIN_NO_ID, PATH_NO_ID].join('\n')],
  ])('with the thread list hidden too, %s: served with no tag of Walnut\'s, one line per line', (_label, text, served) => {
    expect(splitInternalLines(text, true).text).toBe(served)
    expect(stripTurnMarker(text, false, true)).toBe(served)
    // The shared strip's default keeps the tag, as the list rule alone leaves it (main's behaviour).
    const keep = stripInternalLines(text, false, { listHidden: true }).split('\n')
    expect(keep.filter((l) => !/^<\/?walnut-turn-status>$/u.test(l))).toEqual(served.split('\n'))
    expect(keep.filter((l) => /^<\/?walnut-turn-status>$/u.test(l))).toHaveLength(2)
  })
})
