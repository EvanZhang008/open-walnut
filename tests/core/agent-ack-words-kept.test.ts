/**
 * Words a session wrote before the agent-ack line (`<walnut-turn status="agent-ack"/>`) are never
 * dropped: only a turn whose answer is the line ALONE is an acknowledgement (lib/turn-end-marker.ts).
 * 2026-11-30, the org reflection: four agents ended a real answer (one with a decision for the user)
 * with the line; the chats showed it, but the thread check (the answered check, removed 2026-12-19)
 * read the whole reply as an acknowledgement.
 *
 * Class guard: every source file that reads the line is listed with how it keeps the words; a new
 * reader fails here until it is classed, and the readers that decide on a whole turn are checked on
 * a reply of words and the line.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NO_ACTION_TAG, noActionRows, readTurnMarker, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { noticeWordsOf } from '../../src/core/sessions/session-request-notify.js'
import { isAckOnly } from '../../src/core/sessions/ack-on-person.js'

const ROOT = path.resolve(__dirname, '../..')
const WORDS = 'The layout page is ready and one thing is left for you to decide: layout A or B. I recommend B.'
const MARKED = `${WORDS}\n\n${NO_ACTION_TAG}`

/** Each file that reads the line, and how words before it stay. */
const READERS: Record<string, string> = {
  'src/lib/turn-end-marker.ts': 'the one reader: readTurnMarker returns the words, noActionRows folds only a line alone',
  'src/lib/internal-lines.ts': 'leaves the line to turn-end-marker.ts (HELD_ELSEWHERE): strips no words',
  'src/core/peers/envelope-kit.ts': 'a notice quotes the words, the trailing line stripped',
  'src/core/sessions/session-request-notify.ts': 'noticeWordsOf: the words first, ack only when there are none',
  'src/core/org/message-reactions.ts': 'turnLeft: a turn left him something to read when words remain after the line is read off (readTurnMarker)',
  'src/core/org/reply-part.ts': 'a card line\'s part of the reply is the words, the line stripped (stripTurnMarker)',
  'src/lib/card-chat-pieces.ts': 'a part draws a card when words remain as the screen shows them (stripTurnMarker), the store\'s rule',
  'src/core/sessions/voice-aside.ts': 'reads aloud the words, the line stripped (stripTurnMarker); the line alone is nothing to say',
  'src/core/sessions/session-find.ts': 'searches the text as the screen shows it (stripTurnMarker)',
  'src/providers/history-ready-core.ts': 'a reply counts when words remain after the line is read off',
  'src/core/sessions/ack-on-person.ts': 'isAckOnly: a turn that took his words is held only for the line alone (readTurnMarker)',
  'web/src/utils/turn-shape.ts': 'hides a turn only through noActionRows (a line alone)',
  'web/src/utils/session-open-latency.ts': 'a reply counts when words remain after the line is read off',
  'web/src/utils/thread-card.ts': 'a card has an answer when words remain (stripTurnMarker)',
  'web/src/utils/thread-stack-state.ts': 'the last answer is the words (stripTurnMarker)',
  'web/src/components/org/thread-card-text.tsx': 'draws the words (stripTurnMarker)',
  'web/src/components/sessions/SessionChatHistory.tsx': 'folds only noActionRows rows',
  'web/src/components/sessions/turn-words.ts': 'a row is ack only when no words remain after the line is read off (readTurnMarker)',
  'web/src/components/sessions/SessionMessage.tsx': 'draws the words (stripTurnMarker)',
  'web/src/components/sessions/StreamingBlockView.tsx': 'draws the live words (stripTurnMarker)',
  'web/src/components/sessions/chat-cards.tsx': 'draws a reply\'s words outside its threads\' parts (stripTurnMarker)',
  'web/src/components/sessions/chat-thread-card.tsx': 'draws a thread\'s part of a reply as its words (stripTurnMarker)',
  'web/src/components/sessions/chat-card-stored-reply.ts': 'compares a card\'s words with a stored reply\'s, less the line, to find the reply it is (stripTurnMarker)',
  'web/src/components/sessions/chat-thread-card-model.ts': 'compares a reply as written, less the line, with the row\'s words, to draw its cards only then (stripTurnMarker)',
  'web/src/components/quickbar/QuickBarReceipts.tsx': 'draws a receipt\'s reply as its words, live or ended (stripTurnMarker)',
  'web/src/components/quickbar/QuickBarAsk.tsx': 'draws the quick answer as its words, live or ended (stripTurnMarker)',
  'web/src/components/sessions/ThreadReviewSidebar.tsx': 'a live answer\'s excerpt is its words (stripTurnMarker)',
}

const READS_LINE = /readTurnMarker|stripTurnMarker|noActionRows|status="\(\?:agent-ack|\bHELD_ELSEWHERE\b(?!_)/

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('words before the agent-ack line are kept (guard)', () => {
  it('lists every reader of the line, a new one included', () => {
    const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'web/src'))]
      .filter((f) => READS_LINE.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort()
    expect(files, 'a new reader of the agent-ack line: keep the words before it, then list it here').toEqual(Object.keys(READERS).sort())
  })

  it('a reply of words and the line is words to every reader that decides on it', () => {
    expect(readTurnMarker(MARKED)).toEqual({ text: WORDS, noAction: true })
    expect(stripTurnMarker(MARKED)).toBe(WORDS)
    // A notice's turn of words and the line folds nothing; the line alone folds.
    const notice = { role: 'user' as const, text: 'A task you follow replied.' }
    expect([...noActionRows([notice, { role: 'assistant' as const, text: MARKED }], false)]).toEqual([])
    expect([...noActionRows([notice, { role: 'assistant' as const, text: NO_ACTION_TAG }], false)]).toEqual([1])
    expect(noticeWordsOf(MARKED)?.text).toContain('one thing is left for you to decide')
    expect(noticeWordsOf(NO_ACTION_TAG)).toEqual({ text: '', ack: true })
    expect(isAckOnly(MARKED)).toBe(false)
    expect(isAckOnly(NO_ACTION_TAG)).toBe(true)
  })
})
