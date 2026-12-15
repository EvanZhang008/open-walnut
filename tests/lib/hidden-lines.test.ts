/**
 * The lines Walnut hides from a reply travel beside it, so a developer's chat can show them folded
 * (Settings > Advanced, `ui.show_hidden_lines`; 2026-11-25, the user asked for a developer switch
 * that shows what Walnut hides, on by default for him, off for everyone else, folded when shown).
 * src/lib/reply-parts.ts hiddenLinesOf, src/lib/internal-lines.ts splitInternalLines.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { splitInternalLines } from '../../src/lib/internal-lines.js'
import { hiddenLinesOf, replyPartsOf } from '../../src/lib/reply-parts.js'
import { stripTurnMarker, NO_ACTION_TAG } from '../../src/lib/turn-end-marker.js'
import { getHeadHiddenLines, joinParsedRows, parseSessionMessages, type SessionHistoryMessage } from '../../src/core/history-parse.js'
import { shownAcpMessages } from '../../src/providers/acp-journal-projector.js'
import { collectRequestedRevisions } from '../../src/core/history-delta.js'
import { applyRevisedMessages, collectUnsettledIds } from '../../web/src/hooks/history-anchor'
import { hiddenPieces } from '../../web/src/components/sessions/hidden-card-lines-model'

const REPORT = ['Done, the fix is live.', '', 'FOR_USER_STATE: working', 'FOR_USER_NOW: tests run'].join('\n')

describe('hiddenLinesOf', () => {
  // The cases the phone's port (ios-native/Walnut/Timeline/HiddenLines.swift) runs too.
  const SHARED = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/hidden-lines/cases.json'), 'utf8')) as { cases: { name: string; raw: string; shown: string; hidden: string }[] }
  for (const c of SHARED.cases) {
    it(`shared case: ${c.name}`, () => expect(hiddenLinesOf(c.raw, c.shown)).toBe(c.hidden))
  }
  it('is empty when nothing is hidden', () => {
    expect(hiddenLinesOf('a\nb', 'a\nb')).toBe('')
    expect(hiddenLinesOf('', '')).toBe('')
  })
  it('names the lines taken off the end, without the blank line between', () => {
    expect(hiddenLinesOf(REPORT, 'Done, the fix is live.')).toBe('FOR_USER_STATE: working\nFOR_USER_NOW: tests run')
  })
  it('names lines taken from the start and the middle, in order', () => {
    expect(hiddenLinesOf('[Q2]\nOne\nX1\nTwo\nX2\nThree', 'One\nTwo\nThree')).toBe('[Q2]\nX1\nX2')
  })
  it('a line whose trailing space or \\r the hiding trimmed is not hidden', () => {
    expect(hiddenLinesOf('Done.  \r\nFOR_USER_STATE: working\r\n', 'Done.')).toBe('FOR_USER_STATE: working')
  })
  it('a line whose start alone was cut gives only that start, never its words again (review, 2026-11-25)', () => {
    expect(hiddenLinesOf('[v16908844] one\ntwo', 'one\ntwo')).toBe('[v16908844]')
    expect(hiddenLinesOf('[Q4]: Yes, the fix is live.\nMore.\nFOR_USER_STATE: working', 'Yes, the fix is live.\nMore.')).toBe('[Q4]:\nFOR_USER_STATE: working')
  })
  it('everything, when nothing is shown', () => {
    expect(hiddenLinesOf('A\nB', '')).toBe('A\nB')
  })

  // Review listkept r2 L2: a kept list line whose words end it folds as its id and state, with no `|` left hanging.
  it('a kept list line whose words end the line folds as the list line it lost, its separator off', () => {
    expect(splitInternalLines('th-00000000aa01: waiting | needs a pump', true)).toEqual({ text: 'needs a pump', hidden: 'th-00000000aa01: waiting' })
    expect(splitInternalLines('th-00000000aa01: waiting | needs a pump | known', true)).toEqual({ text: 'needs a pump', hidden: 'th-00000000aa01: waiting | known' })
  })
  it('a long rewrite in the middle still answers (compared by set past the table size)', () => {
    const shown = Array.from({ length: 600 }, (_, i) => `kept ${i}`)
    const raw = shown.flatMap((l, i) => (i % 2 ? [l] : [l, `hid ${i}`]))
    const out = hiddenLinesOf(raw.join('\n'), shown.join('\n')).split('\n')
    expect(out).toHaveLength(300)
    expect(out[0]).toBe('hid 0')
  })
  it('reads the turn-end marker the web view takes out', () => {
    const raw = `Nothing to do.\n${NO_ACTION_TAG}`
    expect(hiddenLinesOf(raw, stripTurnMarker(raw))).toBe(NO_ACTION_TAG)
  })
})

describe('replyPartsOf: a reply cut where Walnut hides something, each run in its place', () => {
  const OPEN = '<walnut-card open="th-5eb5fa81b1fd"/>'
  const END = '<walnut-card thread="th-5eb5fa81b1fd" state="answered"/>'
  const shownAgain = (raw: string, shown: string) => replyPartsOf(raw, shown).filter((p) => !p.hidden).map((p) => p.text).join('\n')

  it('a reply with nothing hidden is one shown run; an empty one is none', () => {
    expect(replyPartsOf('a\nb', 'a\nb')).toEqual([{ hidden: false, text: 'a\nb' }])
    expect(replyPartsOf('', '')).toEqual([])
  })
  it('an opening line, the words, then the lines after them, in the order written', () => {
    const raw = [OPEN, 'The fix is live.', '', '- one', '- two', END, NO_ACTION_TAG].join('\n')
    const shown = ['The fix is live.', '', '- one', '- two'].join('\n')
    expect(replyPartsOf(raw, shown)).toEqual([
      { hidden: true, text: OPEN },
      { hidden: false, text: shown },
      { hidden: true, text: `${END}\n${NO_ACTION_TAG}` },
    ])
  })
  it('two threads in one reply: each line stays between the words it was written between', () => {
    const raw = [OPEN, 'First part.', END, '', '<walnut-card open="th-9c41d07ab2e3"/>', 'Second part.', '<walnut-card thread="th-9c41d07ab2e3" state="working"/>'].join('\n')
    const shown = ['First part.', '', 'Second part.'].join('\n')
    const parts = replyPartsOf(raw, shown)
    // The blank line between the two parts is a shown run of its own: it is what `shown` keeps there.
    expect(parts.map((p) => p.hidden)).toEqual([true, false, true, false, true, false, true])
    expect(parts.map((p) => p.text)).toEqual([OPEN, 'First part.', END, '', '<walnut-card open="th-9c41d07ab2e3"/>', 'Second part.', '<walnut-card thread="th-9c41d07ab2e3" state="working"/>'])
    expect(shownAgain(raw, shown)).toBe(shown)
  })
  it('a start cut off a line is a hidden run right before that line', () => {
    expect(replyPartsOf('[Q4] The answer.\nMore.', 'The answer.\nMore.')).toEqual([
      { hidden: true, text: '[Q4]' },
      { hidden: false, text: 'The answer.\nMore.' },
    ])
  })
  it('blank lines the hiding dropped are no run, and the words around them stay one run', () => {
    const raw = ['One.', '', '', 'Two.'].join('\n')
    const shown = ['One.', '', 'Two.'].join('\n')
    expect(replyPartsOf(raw, shown)).toEqual([{ hidden: false, text: shown }])
  })
  it('the shown runs joined are the shown text again, whatever was hidden (the server\'s strip and the view\'s)', () => {
    for (const raw of [REPORT, [OPEN, REPORT, END].join('\n'), `Done.\n${NO_ACTION_TAG}`, `[v16908844] Tagged line.\nPlain.\n${END}`]) {
      const shown = stripTurnMarker(raw)
      expect(shownAgain(raw, shown)).toBe(shown)
      // The same hidden lines the fold shows, in the same order (a blank line between two runs aside).
      const lines = (t: string) => t.split('\n').filter((l) => l.trim())
      expect(replyPartsOf(raw, shown).filter((p) => p.hidden).flatMap((p) => lines(p.text))).toEqual(lines(hiddenLinesOf(raw, shown)))
    }
  })
  it('everything hidden, when nothing is shown', () => {
    expect(replyPartsOf(`${OPEN}\n${END}`, '')).toEqual([{ hidden: true, text: `${OPEN}\n${END}` }])
  })
})

// Review 2026-12-05: a row's words are not always the written reply less its hidden lines, and a
// line that only changed, or belongs to another part, was drawn as one Walnut hid.
describe('replyPartsOf with the lines Walnut hid named', () => {
  const END = '<walnut-card thread="th-0a1b2c3d4e5f" state="answered"/>'
  const hid = (line: string) => line.trim() === END

  it('a path rewritten for a remote host is no hidden line, and its code block stays whole', () => {
    const raw = ['Saved the screenshots:', '```', '/tmp/shots/a.png', '/tmp/shots/b.png', '```', 'All good.', END].join('\n')
    const shown = ['Saved the screenshots:', '```', '/mirror/s1/a.png', '/mirror/s1/b.png', '```', 'All good.'].join('\n')
    expect(replyPartsOf(raw, shown, hid)).toEqual([{ hidden: false, text: shown }, { hidden: true, text: END }])
    // Unnamed, every line left out counts: the reason the saved rows name theirs.
    expect(replyPartsOf(raw, shown).filter((p) => p.hidden).map((p) => p.text)).toContain('/tmp/shots/a.png\n/tmp/shots/b.png')
  })

  it('the first part of a reply cut per question never shows the other parts\' words as hidden', () => {
    const raw = ['Main answer.', '[Q6]', 'Answer to question six.', 'More of it.', END].join('\n')
    expect(replyPartsOf(raw, 'Main answer.', hid)).toEqual([{ hidden: false, text: 'Main answer.' }, { hidden: true, text: END }])
  })

  it('a hidden line written right before a rewritten line stays before it', () => {
    const ABOUT = '<walnut-about tasks="a-1"/>'
    const raw = ['Intro.', ABOUT, 'See /home/me/shot.png', 'Outro.'].join('\n')
    const shown = ['Intro.', 'See /mirror/s1/shot.png', 'Outro.'].join('\n')
    expect(replyPartsOf(raw, shown, (l) => l.trim() === ABOUT)).toEqual([
      { hidden: false, text: 'Intro.' }, { hidden: true, text: ABOUT }, { hidden: false, text: 'See /mirror/s1/shot.png\nOutro.' },
    ])
  })

  it('nothing shown: only the hidden lines', () => {
    expect(replyPartsOf(`words of another part\n${END}`, '', hid)).toEqual([{ hidden: true, text: END }])
  })

  it('a reply too long for the exact walk still places a hidden line at its start and at its end', () => {
    const OPEN = '<walnut-card open="th-0a1b2c3d4e5f"/>'
    const words = Array.from({ length: 700 }, (_, i) => `line ${i} of a long reply`)
    const parts = replyPartsOf([OPEN, ...words, END].join('\n'), words.join('\n'))
    expect(parts.map((p) => p.hidden)).toEqual([true, false, true])
    expect(parts[0]!.text).toBe(OPEN)
    expect(parts[1]!.text).toBe(words.join('\n'))
    expect(parts[2]!.text).toBe(END)
  })
})

describe('every parse that hides Walnut\'s lines from a chat row keeps them beside it', () => {
  const base = { sessionId: 's-1', cwd: '/w', version: '2.1.0' }
  const viaHistory = (t: string) => {
    const jsonl = [
      { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-11-25T01:00:00.000Z', ...base, message: { role: 'user', content: 'hi' } },
      { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-11-25T01:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: t }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n'
    return parseSessionMessages(jsonl).filter((m) => m.role === 'assistant')[0]
  }
  const viaAcp = (t: string) => shownAcpMessages([{ role: 'assistant', text: t, timestamp: '2026-11-25T01:00:01.000Z' }])[0]
  for (const [name, parse] of [['the session history (history-parse.ts)', viaHistory], ['an ACP engine\'s history', viaAcp]] as const) {
    it(`${name}: the reply's words, and its status lines as hidden`, () => {
      const row = parse(REPORT)
      expect(row.text).toBe('Done, the fix is live.')
      expect(row.hidden).toBe('FOR_USER_STATE: working\nFOR_USER_NOW: tests run')
    })
    it(`${name}: no hidden field on a reply Walnut left whole`, () => {
      expect(parse('Just words.\nMore words.')).not.toHaveProperty('hidden')
    })
  }

  it('splitInternalLines leaves a whole reply as it is', () => {
    expect(splitInternalLines('plain')).toEqual({ text: 'plain' })
  })

  // The class: a new place that strips Walnut's lines off a stored chat row must use
  // splitInternalLines, or the developer's fold misses them there. Callers that never make a chat
  // row (a notification, a thread card's answer, a follow line, the web's own view) are listed.
  it('no chat-row parse calls stripInternalLines directly', () => {
    const NOT_A_CHAT_ROW = new Set([
      'src/lib/internal-lines.ts',
      'src/lib/turn-end-marker.ts', // the web's view: SessionMessage folds what it takes out itself
      'src/web/routes/quick-main-follow.ts', // a follow line's text
      'src/web/server.ts', // a subagent result's text
      'src/core/sessions/thread-takeaway.ts', // a thread card's answer
      'src/core/push-notification.ts', // a push preview
      'src/core/sessions/thread-title.ts', // the title model's input
      'src/core/sessions/ack-on-person.ts', // a turn's words read for the agent-ack line alone
      'src/core/org/thread-answered-check.ts', // a thread card's answer: the turn's text outside every pair
    ])
    const root = path.resolve(__dirname, '../..')
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && /\bstripInternalLines\(/.test(fs.readFileSync(path.join(root, rel), 'utf8'))) callers.push(rel)
      }
    }
    walk('src')
    expect(callers.filter((f) => !NOT_A_CHAT_ROW.has(f))).toEqual([])
  })
})

// A message of nothing but card lines is no row (history-parse.ts): its lines go to the `hidden` of
// the turn's reply before it, after that reply's own, so a developer's fold shows the session wrote
// them (2026-11-29); with no reply before it in the turn they stay dropped, as before.
describe('a message of only card lines hands its lines to the reply before it', () => {
  const base = { sessionId: 's-2', cwd: '/w', version: '2.1.0' }
  const FIRST = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
  const SECOND = '<walnut-card thread="th-0f9e8d7c6b5a" state="done"/>'
  const user = (uuid: string, at: number, parent: string | null, content: string) => ({ type: 'user', uuid, parentUuid: parent, timestamp: `2026-11-29T01:00:0${at}.000Z`, ...base, message: { role: 'user', content } })
  const reply = (uuid: string, at: number, parent: string, id: string, text: string) => ({ type: 'assistant', uuid, parentUuid: parent, timestamp: `2026-11-29T01:00:0${at}.000Z`, ...base, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
  const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

  it('one row, its hidden holding both lines in order', () => {
    const rows = parse([user('u-1', 0, null, 'how are the beds?'), reply('a-1', 1, 'u-1', 'msg_1', `Both settled.\n${FIRST}`), reply('a-2', 2, 'a-1', 'msg_2', SECOND)])
    const replies = rows.filter((m) => m.role === 'assistant')
    expect(replies).toHaveLength(1)
    expect(replies[0]!.text).toBe('Both settled.')
    expect(replies[0]!.hidden).toBe(`${FIRST}\n\n${SECOND}`)
  })

  it('with no message of only card lines, the row is as before', () => {
    const rows = parse([user('u-1', 0, null, 'how are the beds?'), reply('a-1', 1, 'u-1', 'msg_1', `Both settled.\n${FIRST}`)])
    const replies = rows.filter((m) => m.role === 'assistant')
    expect(replies).toHaveLength(1)
    expect(replies[0]!.hidden).toBe(FIRST)
  })

  it('a reply with nothing hidden takes the lines alone; one in an earlier turn takes none', () => {
    const lone = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), reply('a-2', 2, 'a-1', 'msg_2', SECOND)]).filter((m) => m.role === 'assistant')
    expect(lone.map((m) => m.hidden)).toEqual([SECOND])
    const later = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), user('u-2', 2, 'a-1', 'and now?'), reply('a-2', 3, 'u-2', 'msg_2', SECOND)])
    expect(later.filter((m) => m.role === 'assistant').map((m) => m.hidden)).toEqual([undefined])
    expect(later.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
  })
})

// A message of only card lines that lands AFTER a client holds the turn's reply reaches its fold
// through the delta's revision path (history-delta.ts): the parse serves the newest turn's reply
// unsettled, the client asks for it by id, the server hands back its fresh copy, and the client
// takes a copy whose hidden lines changed. Each layer is the real one, chained.
describe('a later message of only card lines reaches a reply the client already holds', () => {
  const base = { sessionId: 's-3', cwd: '/w', version: '2.1.0' }
  const FIRST = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
  const SECOND = '<walnut-card thread="th-0f9e8d7c6b5a" state="done"/>'
  const head = [
    { type: 'user', uuid: 'u-1', parentUuid: null, timestamp: '2026-11-29T02:00:00.000Z', ...base, message: { role: 'user', content: 'how are the beds?' } },
    { type: 'assistant', uuid: 'a-1', parentUuid: 'u-1', timestamp: '2026-11-29T02:00:01.000Z', ...base, message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: `Both settled.\n${FIRST}` }] } },
  ]
  // Walnut's Stop hook sent a missing line back (an injected line of the same turn), and the session answered with it alone.
  const later = [
    { type: 'user', uuid: 'u-2', parentUuid: 'a-1', timestamp: '2026-11-29T02:00:02.000Z', isMeta: true, ...base, message: { role: 'user', content: 'Stop hook feedback:\nWalnut: end your reply with the card line for th-0f9e8d7c6b5a.' } },
    { type: 'assistant', uuid: 'a-2', parentUuid: 'u-2', timestamp: '2026-11-29T02:00:03.000Z', ...base, message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: SECOND }] } },
  ]
  const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

  it('the client asks for the reply again, and its fold then shows both card rows, no reload', () => {
    const held = parse(head)
    const reply = held.find((m) => m.role === 'assistant')!
    expect(reply.hidden).toBe(FIRST)
    // Served unsettled: the client's next delta names it.
    const ask = collectUnsettledIds(held)
    expect(ask).toContain('msg_1')
    // The session writes the later message; the server answers the delta's revision request.
    const now = parse([...head, ...later])
    expect(now.filter((m) => m.role === 'assistant')).toHaveLength(1)
    const { revised, ambiguous } = collectRequestedRevisions(now, ask.filter((id) => now.some((m) => m.msgId === id)))
    expect(ambiguous).toBe(false)
    const after = applyRevisedMessages(held, revised)
    expect(after).not.toBe(held)
    const shown = after.find((m) => m.msgId === 'msg_1')!
    expect(shown.hidden).toBe(`${FIRST}\n\n${SECOND}`)
    expect(hiddenPieces(shown.hidden!).filter((p) => p.kind === 'id').map((p) => (p as { id: string }).id)).toEqual(['th-a1b2c3d4e5f6', 'th-0f9e8d7c6b5a'])
  })

  it('once his next message starts a turn, the reply before it is settled', () => {
    const next = { type: 'user', uuid: 'u-3', parentUuid: 'a-2', timestamp: '2026-11-29T02:00:04.000Z', ...base, message: { role: 'user', content: 'thanks' } }
    const rows = parse([...head, ...later, next])
    expect(rows.find((m) => m.msgId === 'msg_1')!.unsettled).toBeUndefined()
  })
})

// Every place that puts two parses side by side (the incremental read's prefix and tail, a roll,
// a fork's ancestors and its own rows) joins them with joinParsedRows, so they read as one parse.
describe('joinParsedRows', () => {
  const base = { sessionId: 's-4', cwd: '/w', version: '2.1.0' }
  const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
  const line = (uuid: string, at: number, parent: string | null, role: 'user' | 'assistant', body: string, id?: string, extra: object = {}) => ({
    type: role, uuid, parentUuid: parent, timestamp: `2026-11-29T03:00:0${at}.000Z`, ...base, ...extra,
    message: role === 'user' ? { role, content: body } : { id, role, content: [{ type: 'text', text: body }] },
  })
  const parse = (lines: object[]) => parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const earlierLines = [line('u-1', 0, null, 'user', 'lay out the beds'), line('a-1', 1, 'u-1', 'assistant', 'Rows along the fence.', 'msg_1')]

  it('gives the later part\'s card lines to the reply in the earlier part, as a copy, once', () => {
    const earlier = parse(earlierLines)
    const later = parse([line('a-2', 2, 'a-1', 'assistant', CARD, 'msg_2')])
    expect(later).toHaveLength(0)
    expect(getHeadHiddenLines(later)).toBe(CARD)
    const joined = joinParsedRows(earlier, later)
    expect(joined.find((m) => m.msgId === 'msg_1')!.hidden).toBe(CARD)
    expect(earlier.find((m) => m.msgId === 'msg_1')!.hidden).toBeUndefined()
    // Joined again from a prefix that already holds them (the disk cache kept a joined read): once.
    expect(joinParsedRows(joined, later).find((m) => m.msgId === 'msg_1')!.hidden).toBe(CARD)
    // The same as one parse of both runs.
    expect(joined.find((m) => m.msgId === 'msg_1')!.hidden).toBe(parse([...earlierLines, line('a-2', 2, 'a-1', 'assistant', CARD, 'msg_2')]).find((m) => m.msgId === 'msg_1')!.hidden)
  })

  it('a turn the earlier part closed without a reply drops them, as one parse does', () => {
    const earlier = parse([...earlierLines, line('u-2', 2, 'a-1', 'user', 'and the shelf?')])
    const joined = joinParsedRows(earlier, parse([line('a-2', 3, 'u-2', 'assistant', CARD, 'msg_2')]))
    expect(joined.some((m) => m.hidden)).toBe(false)
  })

  it('hands them on when neither part holds the turn\'s reply yet', () => {
    const lines = parse([line('a-2', 2, 'a-1', 'assistant', CARD, 'msg_2')])
    expect(getHeadHiddenLines(joinParsedRows([], lines))).toBe(CARD)
  })

  it('leaves one turn-reply mark, on the newest reply, without changing either part', () => {
    const earlier = parse(earlierLines)
    const later = parse([line('u-2', 2, 'a-1', 'user', 'and the shelf?'), line('a-2', 3, 'u-2', 'assistant', 'Painted.', 'msg_2')])
    expect(earlier.find((m) => m.msgId === 'msg_1')!.unsettled).toBe(true)
    const joined = joinParsedRows(earlier, later)
    expect(joined.filter((m) => m.unsettled).map((m) => m.msgId)).toEqual(['msg_2'])
    expect(earlier.find((m) => m.msgId === 'msg_1')!.unsettled, 'the earlier part is shared, never changed').toBe(true)
  })

  it('keeps a queued user row\'s own unsettled mark; a send still queued has not ended the turn', () => {
    const queued: SessionHistoryMessage = { role: 'user', text: 'one more', msgId: 'queue-1', unsettled: true, queued: true }
    const joined = joinParsedRows(parse(earlierLines), [queued])
    expect(joined.find((m) => m.msgId === 'queue-1')!.unsettled).toBe(true)
    expect(joined.find((m) => m.msgId === 'msg_1')!.unsettled).toBe(true)
  })
})
