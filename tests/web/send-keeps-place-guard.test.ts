/**
 * His own send takes a conversation to its end only by the one rule (web/src/utils/send-keeps-place.ts,
 * experiment chat_send_keeps_place). 2026-12-15, the user: "walnut shouldn't auto go to bottom if
 * user is reply not at bottom": he read a point earlier in a chat, wrote about it, and the send
 * threw him to the newest message. Six places did that, each with code of its own: the session
 * chat, a Tree Mode page, the letter reader, a review card, a comment card and the quick bar.
 *
 * This keeps it one rule. Every file of web/src that takes a box to its end (a write of its scroll
 * height, `scrollToEnd`, `toLiveEnd`, a `scrollToBottomNonce`, an end marker scrolled into view) is
 * listed here as one of:
 *   - 'send': it does so on his own send, and asks the rule first (`sendGoesToEnd`, or for the Tree
 *     Mode page's extra jump, the experiment itself);
 *   - 'follows': it keeps a box at its end only while he is there already, so a send from earlier in
 *     it moves nothing;
 *   - 'his ask': he asked to go there (the arrow, a quote put in the composer, a list he opened);
 *   - 'own box': a box of its own that is no conversation he reads (the text he types, a log).
 * A new file that takes a box to its end fails here until it is listed; one that does it on his
 * send is a 'send' and asks the rule. Read from the source; the scanner's own cases run on invented text.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental'

const ROOT = process.cwd()

/** A line that takes a box to its end. */
const TO_END = /scrollTop\s*=\s*[\w.!?]+\.scrollHeight|\bscrollToEnd\(|\btoLiveEnd\(|scrollToBottomNonce=|(?:end|bottom|last)\w*(?:\.current)?\??\.scrollIntoView/i
/** What a 'send' file asks before it moves. */
const ASKS_RULE = /\bsendGoesToEnd\(/
/** The one 'send' that asks the experiment itself: its jump is extra to the page's own rule, and only runs with it off. */
const EXTRA_JUMP = 'web/src/components/sessions/TreeSplitLeft.tsx'

type Role = 'send' | 'follows' | 'his ask' | 'own box'

const FILES: Record<string, { role: Role; why: string }> = {
  'web/src/components/sessions/SessionChatHistory.tsx': { role: 'send', why: 'Path A-0: his send from the composer; its other writes follow the end or are the arrow' },
  'web/src/components/sessions/TreeSplitLeft.tsx': { role: 'send', why: 'a Tree Mode page\'s jump after its composer\'s send: only with the experiment off' },
  'web/src/components/inbox/useThreadPane.ts': { role: 'send', why: 'followSend: his reply in the letter reader' },
  'web/src/components/sessions/ThreadReviewSidebar.tsx': { role: 'send', why: 'followEnd: a send from a review card\'s box' },
  'web/src/components/sessions/ThreadCommentCard.tsx': { role: 'send', why: 'a send from the comment card pins its conversation to the end' },
  'web/src/components/quickbar/QuickBarAsk.tsx': { role: 'send', why: 'a question asked in the quick bar' },
  'web/src/components/chat/ChatPanel.tsx': { role: 'follows', why: 'a plugin chat and the notes chat: only while near the end (isNearBottom)' },
  'web/src/components/topics/TopicChat.tsx': { role: 'follows', why: 'a topic\'s lines: only while near the end (nearEnd)' },
  'web/src/components/sessions/useLineAnchor.ts': { role: 'follows', why: 'the chat changed width while following its end' },
  'web/src/hooks/useThreadMapLayout.ts': { role: 'follows', why: 'the thread map\'s gutter changed while following the end' },
  'web/src/components/sessions/useWindowEnd.ts': { role: 'his ask', why: 'toLiveEnd itself: the pass to the chat\'s end its callers ask for' },
  'web/src/components/sessions/SessionPanel.tsx': { role: 'his ask', why: 'scrollToBottomNonce: a quote put in the composer (Ask about this), never a send' },
  'web/src/components/sessions/reading-place.ts': { role: 'his ask', why: 'a pane he left at its end comes back there' },
  'web/src/components/sessions/ChatEarlierBlock.tsx': { role: 'his ask', why: 'Load earlier turns: keeps his distance from the end, no move to it' },
  'web/src/components/sessions/PhoneTimelinePills.tsx': { role: 'his ask', why: 'a tap on the phone\'s pill: to the card that waits for him' },
  'web/src/utils/open-at-newest.ts': { role: 'his ask', why: 'a conversation he opened starts at its newest message' },
  'web/src/components/chat/ChatInput.tsx': { role: 'own box', why: 'the text he types: the caret at the end of a recalled prompt' },
  'web/src/components/sessions/PassageCommentMarks.tsx': { role: 'own box', why: 'the text he edits: the caret at its end' },
  'web/src/components/sessions/UserMessagesSummary.tsx': { role: 'own box', why: 'the list of his messages above a chat, no box to write in' },
  'web/src/components/settings/PluginJobsControls.tsx': { role: 'own box', why: 'a job\'s log lines in Settings' },
  'web/src/popout/PopoutExtTasks.tsx': { role: 'own box', why: 'what the task said last, in the pop-out: a few lines that show their end' },
}

const comment = (line: string) => line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')

/** Whether `source` takes a box to its end, comments left out. */
function takesToEnd(source: string): boolean {
  return source.split('\n').some((raw) => { const line = raw.trim(); return !comment(line) && TO_END.test(line) })
}

function under(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (
    e.isDirectory() ? under(`${dir}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}/${e.name}`] : []
  ))
}

const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const movers = () => under('web/src').filter((f) => takesToEnd(read(f))).sort()

describe('a send takes a conversation to its end only by the one rule', () => {
  it('the experiment is registered, off by default', () => {
    const flag = EXPERIMENTAL_FEATURES.find((f) => f.id === 'chat_send_keeps_place')
    expect(flag?.default).toBe(false)
  })

  it('every file that takes a box to its end is listed with what it is', () => {
    expect(movers().filter((f) => !FILES[f]), 'a new file takes a box to its end: list it in FILES. On his own send it is a \'send\' and asks sendGoesToEnd (web/src/utils/send-keeps-place.ts) first, so a send from earlier in a conversation leaves it where he reads').toEqual([])
  })

  it('lists no file that no longer does', () => {
    const now = new Set(movers())
    expect(Object.keys(FILES).filter((f) => !now.has(f))).toEqual([])
  })

  it('each one that moves on his send asks the rule', () => {
    const sends = Object.entries(FILES).filter(([, x]) => x.role === 'send').map(([f]) => f)
    expect(sends.length).toBe(6)
    expect(sends.filter((f) => f !== EXTRA_JUMP && !ASKS_RULE.test(read(f)))).toEqual([])
  })

  it('the letter reader sends through the pane\'s followSend, and its own follow stays the button\'s', () => {
    const letter = read('web/src/components/inbox/LetterView.tsx')
    expect(letter).toContain('followSend(sendKeepsPlaceOn)')
    expect(letter.match(/\.follow\(\)/g)?.length, 'thread.follow() is the "New reply below" button only').toBe(1)
  })

  it('the Tree Mode page jumps after its send only with the experiment off', () => {
    expect(read('web/src/components/sessions/TreeSplitLeft.tsx')).toMatch(/if \(ok && !sendKeepsPlaceOn\) setScrollNonce\(/)
  })
})

describe('the scanner', () => {
  it('sees each way a box is taken to its end', () => {
    expect(takesToEnd('el.scrollTop = el.scrollHeight;')).toBe(true)
    expect(takesToEnd('if (box.current) box.current.scrollTop = box.current.scrollHeight')).toBe(true)
    expect(takesToEnd('  scrollToEnd(el);')).toBe(true)
    expect(takesToEnd('  toLiveEnd();')).toBe(true)
    expect(takesToEnd('<SessionChatHistory scrollToBottomNonce={n} />')).toBe(true)
    expect(takesToEnd('endRef.current?.scrollIntoView({ block: \'nearest\' });')).toBe(true)
    // A distance kept from the end reads as one too: listed, as his ask.
    expect(takesToEnd('scroller.scrollTop = scroller.scrollHeight - dist;')).toBe(true)
  })

  it('leaves out comments and moves that are not to an end', () => {
    expect(takesToEnd('// el.scrollTop = el.scrollHeight;')).toBe(false)
    expect(takesToEnd(' * scrollToEnd(el) puts a box at its end')).toBe(false)
    expect(takesToEnd('el.scrollTop = rec.scrollTop;')).toBe(false)
    expect(takesToEnd('row.scrollIntoView({ block: \'center\' });')).toBe(false)
  })
})
