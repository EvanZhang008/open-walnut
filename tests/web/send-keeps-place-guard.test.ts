/**
 * The user's own send takes a conversation to its end only by the one rule (web/src/utils/send-keeps-place.ts,
 * experiment chat_send_keeps_place). A send made while reading earlier in a chat must leave the
 * scroll position where it is. Until 2026-12-15 a reply written from an earlier point jumped
 * to the newest message. Six places did that, each with code of its own: the session
 * chat, a Tree Mode page, the letter reader, a review card, a comment card and the quick bar.
 *
 * This keeps it one rule. Every file of web/src that takes a box to its end (a write of its scroll
 * height, `scrollToEnd`, `toLiveEnd`, a `scrollToBottomNonce`, an end marker scrolled into view) is
 * listed here as one of:
 *   - 'send': it does so on his own send, and asks the rule first (`sendGoesToEnd`, or for the Tree
 *     Mode page's extra jump, the experiment itself);
 *   - 'follows': it keeps a box at its end only while he is there already, so a send from earlier in
 *     it moves nothing;
 *   - 'his ask': he asked to go there (the arrow, a list he opened; a quote put in the composer too,
 *     but not with the experiment on: he is discussing the point he reads);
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
  'web/src/components/sessions/load-bottom-pin.ts': { role: 'follows', why: 'a chat opened at its end stays there while its rows load, until his own input' },
  'web/src/hooks/useThreadMapLayout.ts': { role: 'follows', why: 'the thread map\'s gutter changed while following the end' },
  'web/src/components/sessions/useWindowEnd.ts': { role: 'his ask', why: 'toLiveEnd itself: the pass to the chat\'s end its callers ask for' },
  'web/src/components/sessions/SessionPanel.tsx': { role: 'his ask', why: 'scrollToBottomNonce: a quote put in the composer (Ask about this), never a send; with the experiment on only the reader split\'s open feeds it' },
  'web/src/components/sessions/useJumpBack.ts': { role: 'his ask', why: 'Back to where I was, from a jump he made at the end' },
  'web/src/components/sessions/reading-place.ts': { role: 'his ask', why: 'a pane he left at its end comes back there' },
  'web/src/components/sessions/earlier-rows-place.ts': { role: 'his ask', why: 'Load earlier turns: keeps his distance from the end, no move to it' },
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

/** The lines of `source` outside comments that hold `needle`. */
const codeLines = (source: string, needle: string) => source.split('\n').map((l) => l.trim()).filter((l) => !comment(l) && l.includes(needle))

describe('a quote put in the composer leaves the chat where he reads', () => {
  const panel = read('web/src/components/sessions/SessionPanel.tsx')

  it('every place that hands a chat its scroll-to-end nonce asks the experiment, or is the page\'s own send nonce', () => {
    const bad: string[] = []
    for (const f of under('web/src')) {
      for (const line of codeLines(read(f), 'scrollToBottomNonce=')) {
        if (!/sendKeepsPlaceOn/.test(line) && !(f === EXTRA_JUMP && /scrollToBottomNonce=\{scrollNonce\}/.test(line))) bad.push(`${f}: ${line}`)
      }
    }
    expect(bad, 'a nonce that takes a chat to its end outside the one rule: with the experiment on, a prefill (a quote in the composer) must not feed it').toEqual([])
  })

  it('only these files mention the nonce at all, so a spread or another shape of the prop cannot slip past the line check', () => {
    const files = under('web/src').filter((f) => codeLines(read(f), 'scrollToBottomNonce').length > 0).sort()
    expect(files, 'a new file names scrollToBottomNonce: read how it is fed, then list it here (a prefill must not feed it with the experiment on)').toEqual([
      'web/src/components/sessions/SessionChatHistory.tsx',
      'web/src/components/sessions/SessionPanel.tsx',
      'web/src/components/sessions/SessionReaderPane.tsx',
      'web/src/components/sessions/TreeSplitLeft.tsx',
    ])
  })

  it('a composer focus request that names no option takes the chat to its end: only the listed uses', () => {
    // requestComposerFocus() with no `keepTimelinePosition` bumps the scroll counter. Today's uses:
    // the reader split opening on a message (his ask) and the prop handed to the chat (which never calls it).
    const bare = /(?:[:=]\s*\{?\s*requestComposerFocus\b|\b(?:requestComposerFocus|onRequestComposerFocus)\??\.?\(\s*\))/
    const found: Record<string, number> = {}
    for (const f of under('web/src')) {
      const n = codeLines(read(f), 'omposerFocus').filter((l) => bare.test(l) && !/keepTimelinePosition/.test(l)).length
      if (n > 0) found[f] = n
    }
    expect(found, 'a new requestComposerFocus() without { keepTimelinePosition: true } takes the chat to its end: pass the option, or list it here as his ask').toEqual({
      'web/src/components/sessions/SessionPanel.tsx': 2,
    })
  })

  it('a prefill that reveals a hidden chat puts it at its end through the one helper, also with the experiment on', () => {
    // The hidden column is display:none and may come back at scrollTop 0 (SessionChatHistory), and the
    // prefill count no longer moves the chat with the experiment on: the reveal bumps the other counter.
    const helper = panel.slice(panel.indexOf('const revealChatForPrefill ='), panel.indexOf('// Once per mount, and without moving the timeline'))
    expect(helper).toMatch(/if \(always \|\| chatCollapsedRef\.current\) setComposerScrollNonce\(/)
    expect(panel).toContain('chatCollapsedRef.current = chatCollapsed')
    expect(codeLines(panel, 'revealChatForPrefill(').length, 'handleSelectCode, inject, terminal, composer insert, quote in chat, rewind').toBe(6)
    expect(codeLines(panel, 'revealChatForPrefill(true)').length, 'a rewind remounts the timeline: always').toBe(1)
    // No prefill path reveals the chat by hand again.
    const lines = panel.split('\n')
    const hand: string[] = []
    lines.forEach((l, i) => {
      if (!l.includes('setPrefillNonce(') || comment(l.trim())) return
      const next = lines.slice(i + 1, i + 7).findIndex((x) => /^\s*setChatCollapsed\(false\)/.test(x))
      if (next >= 0) hand.push(`line ${i + 1}`)
    })
    expect(hand, 'a prefill path sets setChatCollapsed(false) itself: use revealChatForPrefill').toEqual([])
  })

  it('the session panel feeds it the prefill count only with the experiment off', () => {
    // On: the reader split\'s own counter only. Off: today\'s sum, byte for byte.
    expect(panel).toMatch(/scrollToBottomNonce=\{sendKeepsPlaceOn \? (\w+) : prefillNonce \+ \1\}/)
    expect(panel).toMatch(/const sendKeepsPlaceOn = useExperimental\('chat_send_keeps_place'\)/)
  })

  it('the quote paths all bump the one prefill count, and no quote path bumps the other count', () => {
    // A passage, a card, a diff selection, a terminal block: each bumps prefillNonce (gated above), none the scroll counter.
    expect(codeLines(panel, 'setPrefillNonce(').length).toBeGreaterThanOrEqual(7)
    expect(codeLines(panel, 'setComposerScrollNonce(').length, 'the writers of the other counter: requestComposerFocus, revealChatForPrefill, and words sent from an earlier session that arrive here').toBe(3)
  })
})

describe('a send that failed out of sight is marked on the arrow', () => {
  const button = read('web/src/components/common/ScrollToBottomButton.tsx')
  const pills = read('web/src/components/sessions/PhoneTimelinePills.tsx')
  const history = read('web/src/components/sessions/SessionChatHistory.tsx')
  const css = read('web/src/styles/scroll-jump.css')

  it('the one arrow draws the dot, as a plain round red mark with no words', () => {
    expect(button).toMatch(/\{mark && <span className="scroll-to-bottom-dot" aria-hidden="true" \/>\}/)
    const rule = css.match(/\.scroll-to-bottom-dot\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/border-radius:\s*50%/)
    expect(rule).toMatch(/background:\s*var\(--error\)/)
    expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })

  it('the count badge steps aside while the dot shows, so they never overlap', () => {
    expect(button).toMatch(/\{!mark && badge != null && badge !== false && <span className="scroll-to-bottom-badge"/)
  })

  it('the chat hands over the failed ids that are drawn: after the consumed filter and the dedupe', () => {
    const dedupeAt = history.indexOf('const deduped = dedupeOptimisticMessages(')
    const failedAt = history.indexOf('const failedDrawnIds =')
    expect(dedupeAt).toBeGreaterThan(0)
    expect(failedAt, 'failedDrawnIds reads deduped, so it comes after it').toBeGreaterThan(dedupeAt)
    expect(history).toMatch(/ownBubbles\.failed\.filter\(\(id\) => deduped\.some\(\(m\) => m\.queueId === id\)\)/)
    // The effect that follows his sends depends on the COUNT only, never on the object or the ids.
    expect(history).toContain('const ownBubbleCount = ownBubbles.count')
    expect(history).toMatch(/\}, \[ownBubbleCount, currentKey, releasePlace, toLiveEnd\]\)/)
  })

  it('the timeline\'s arrow says so in its name, and the chat hands the ids over only with the experiment on', () => {
    expect(pills).toContain("export const FAILED_OUT_OF_SIGHT_LABEL = 'Scroll to bottom, a message was not sent'")
    expect(pills).toMatch(/label=\{failedOut \? FAILED_OUT_OF_SIGHT_LABEL/)
    expect(pills).toMatch(/mark=\{failedOut\}/)
    expect(history).toMatch(/\{\.\.\.\(sendKeepsPlaceOn \? \{ failedIds: failedDrawnIds \} : \{\}\)\}/)
  })

  it('the mark reads the chat\'s own changes only, and writes no scroll', () => {
    const hook = pills.slice(pills.indexOf('function useFailedOutOfSight'), pills.indexOf('export function TimelineBottomPills'))
    expect(hook).toContain('useScrollerWatch(')
    expect(hook).not.toMatch(/scrollTop\s*=|scrollTo\(|scrollBy\(|scrollIntoView\(/)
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
