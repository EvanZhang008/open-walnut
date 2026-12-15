/**
 * The class guard of Walnut's own lines in a reply drawn with hidden parts shown (experiment
 * chat_hidden_parts; 2026-12-15: a reply that updated two threads drew six closed lines, a kept status
 * list of four lines read as eight rows, its cut-off ids each a closed line between its lines, and the
 * last closed line of a reply jumped in after the turn ended). For ONE reply, everything Walnut hid of
 * its own lines is ONE closed line at the end of the reply's text (hidden-card-lines-model.ts
 * replyDrawn, drawn by ReplyOwnLines), there from the first line hidden while the reply streams.
 *
 * Over every reply of the shared cases (tests/fixtures/internal-lines/cases.json, list-hidden-cases.json,
 * the replies the two other hidden-line guards read), with the thread list switch off and on, as a
 * saved row (before and after the chat's raw read) and as a live row at every streaming cut (every
 * line), the reply goes the way SessionMessage takes it and:
 *   - at most one closed line is drawn, and it is the last thing of the reply;
 *   - no line Walnut hid of its own (a thread line, a cut-off id, a tag of Walnut's) is drawn outside it;
 *   - words with only Walnut's own lines between them are one part: the reply's words, unbroken;
 *   - once a live reply has its closed line, it keeps it at every later cut, and the saved row has it.
 * The drawers are read too: one closed line per reply, after the reply's parts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hiddenLinesOf, replyPartsOf, splitInternalLines } from '../../src/lib/internal-lines'
import { stripTurnMarker } from '../../src/lib/turn-end-marker'
import { finishedLines, hiddenRuns, ownLinesOf, replyDrawn, walnutTagOf, type ReplyDrawn } from '../../web/src/components/sessions/hidden-card-lines-model'
import { threadLineForm } from '../../src/lib/internal-lines'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const trimmed = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)

/**
 * A reply as SessionMessage draws it with hidden parts shown (its knownHidden, hiddenParts,
 * hiddenAfter and replyDrawnParts): `live` a row still streaming (its words as StreamingBlockView
 * makes them, the reply as written beside them), else the saved row as the server's split serves it,
 * with its written copy once the raw read answered (`ready`) or none yet.
 */
function drawReply(raw: string, listHidden: boolean, row: 'live' | 'saved' | 'ready'): ReplyDrawn & { words: string } {
  const served = row === 'live' ? { text: stripTurnMarker(raw, true, listHidden), hidden: '' } : splitInternalLines(raw, listHidden)
  const text = stripTurnMarker(served.text, false, listHidden)
  const known = trimmed(`${served.hidden ?? ''}\n${hiddenLinesOf(served.text, text)}`)
  const written = row === 'saved' ? served.text : raw
  const takenOf = (t: string) => trimmed(hiddenLinesOf(t, stripTurnMarker(t, false, listHidden)))
  const live = row === 'live' && !written.endsWith('\n') ? takenOf(finishedLines(written)) : []
  const hidden = new Set([...known, ...takenOf(written), ...live])
  const parts = replyPartsOf(written, text, (line) => hidden.has(line.trim()))
  const placed = parts.flatMap((p) => (p.hidden ? trimmed(p.text) : []))
  const left = known.filter((l) => !placed.includes(l))
  const rest = row !== 'saved' ? left : trimmed(ownLinesOf(left.join('\n')))
  const after = [...new Set([...placed, ...rest])].filter((l) => !placed.includes(l)).join('\n')
  return { ...replyDrawn(parts, after), words: text }
}

/** What a drawn reply does wrong, if anything (empty: nothing). A part that is neither words nor marks is a closed line of its own. */
function faultsOf(drawn: ReplyDrawn & { words: string }): string[] {
  const out: string[] = []
  const kinds = drawn.parts.map((p) => p.kind as string)
  const closed = kinds.filter((k) => k !== 'words' && k !== 'marks').length + (drawn.fold.length ? 1 : 0)
  if (closed > 1) out.push(`${closed} closed lines in one reply: ${kinds.join(', ')}, then the closed line`)
  if (kinds.some((k) => k !== 'words' && k !== 'marks')) out.push(`a closed line in the middle of the reply: ${kinds.join(', ')}`)
  for (const p of drawn.parts) {
    if (p.kind !== 'marks') continue
    for (const item of p.items) {
      if (hiddenRuns([item])[0]?.folded || walnutTagOf(item) !== null || threadLineForm(item) === 'id') out.push(`a line of Walnut's own drawn outside the closed line: ${item}`)
    }
  }
  const words = drawn.parts.filter((p) => p.kind === 'words')
  if (!drawn.parts.some((p) => p.kind === 'marks') && words.length > 1) out.push(`the words cut in ${words.length} with no mark between them`)
  if (words.length === 1 && words[0].kind === 'words' && words[0].text.trim() !== drawn.words.trim() && !drawn.parts.some((p) => p.kind === 'marks')) {
    out.push(`the words drawn are not the reply's words:\n${words[0].text}\n--- vs ---\n${drawn.words}`)
  }
  return out
}

/** The replies the two other hidden-line guards read: the shared cases, the list rule's, a wrapped block, card lines. */
function replies(): Array<{ text: string; streaming?: boolean }> {
  const cases: Array<{ text: string; streaming?: boolean }> = JSON.parse(read('tests/fixtures/internal-lines/cases.json'))
  const listCases: Array<{ text: string }> = JSON.parse(read('tests/fixtures/internal-lines/list-hidden-cases.json'))
  const WRAPPED = ['The beds are dug.\n\n<walnut-turn-status>\nth-0a1b2c3d4e5f: done | the plan is in /srv/garden/plan.txt | known\nth-1b2c3d4e5f60: done | the hedge is cut | known\n</walnut-turn-status>']
  const CARDS = ['<walnut-card open="th-0a1b2c3d4e5f"/>\nThe beds are dug.\n<walnut-card thread="th-0a1b2c3d4e5f" state="answered" latest="beds dug"/>\n\n<walnut-card open="th-1b2c3d4e5f60"/>\nThe hedge is cut.\n<walnut-card thread="th-1b2c3d4e5f60" state="working"/>\n<walnut-about tasks="abc-123"/>\n<walnut-turn status="agent-ack"/>']
  return [...cases, ...listCases, ...[...WRAPPED, ...CARDS].map((text) => ({ text }))]
}

/**
 * Every streaming cut of a reply: each line as it ends, and again with its line break. A case written
 * as a cut already (`streaming`) ends on a line still coming in: that line gets no break of its own.
 */
const cuts = (raw: string, streaming?: boolean) => raw.split('\n').flatMap((_l, i, lines) => {
  const upTo = lines.slice(0, i + 1).join('\n')
  return streaming && i === lines.length - 1 ? [upTo] : [upTo, `${upTo}\n`]
})

describe('one closed line per reply holds everything Walnut hid of its own lines (experiment chat_hidden_parts)', () => {
  it('a reply that updates two threads, and a kept list with its ids cut off, each draw one closed line after unbroken words', () => {
    const two = replies().at(-1)!.text
    const drawn = drawReply(two, false, 'ready')
    expect(faultsOf(drawn)).toEqual([])
    expect(drawn.parts.map((p) => p.kind)).toEqual(['words'])
    expect(drawn.fold).toHaveLength(6)
    const list = 'Where things stand:\n\nth-0a1b2c3d4e5f: waiting | the seed order is placed with /srv/garden/order.txt | known\nth-1b2c3d4e5f60: done | the hedge is cut, see /srv/garden/hedge.txt | known\nth-2c3d4e5f6071: working | the pond liner is in /srv/garden/pond.txt | known\nth-3d4e5f607182: waiting | the bulbs, /srv/garden/bulbs.txt | known'
    const kept = drawReply(list, true, 'ready')
    expect(faultsOf(kept)).toEqual([])
    expect(kept.parts.filter((p) => p.kind === 'words')).toHaveLength(1)
  })

  it('over the shared cases, saved and live at every cut, list switch off and on: one closed line at the end, nothing of Walnut\'s outside it', () => {
    let replyCount = 0
    let withFold = 0
    const bad: string[] = []
    for (const { text: raw, streaming } of replies()) {
      for (const listHidden of [false, true]) {
        replyCount++
        let had: string[] = []
        for (const cut of cuts(raw, streaming)) {
          const live = drawReply(cut, listHidden, 'live')
          for (const f of faultsOf(live)) bad.push(`${f}\n  live cut of: ${cut.slice(0, 160)}`)
          // Once there, the closed line stays at every later cut, unless the strip shows its lines
          // again (a block that turns out to ask him stays in the words: not this guard's rule).
          const words = new Set(trimmed(live.words))
          if (had.length && !live.fold.length && !had.every((l) => trimmed(l).every((x) => words.has(x)))) bad.push(`the closed line went away at a later cut: ${cut.slice(0, 160)}`)
          had = live.fold
        }
        for (const row of ['saved', 'ready'] as const) {
          const drawn = drawReply(raw, listHidden, row)
          for (const f of faultsOf(drawn)) bad.push(`${f}\n  ${row} row of: ${raw.slice(0, 160)}`)
          if (drawn.fold.length) withFold++
        }
      }
    }
    expect(bad.slice(0, 8), `${bad.length} faults`).toEqual([])
    expect(replyCount).toBeGreaterThan(40)
    expect(withFold).toBeGreaterThan(40)
  })

  it('the check refuses a second closed line in the middle of a reply, and a Walnut line drawn as a mark', () => {
    const planted = { parts: [{ kind: 'words', text: 'The beds are dug.', key: 'w0', n: 0 }, { kind: 'fold', items: ['<walnut-card open="th-0a1b2c3d4e5f"/>'], key: 'f0' }, { kind: 'words', text: 'The hedge is cut.', key: 'w1', n: 1 }], fold: ['<walnut-turn status="agent-ack"/>'], words: 'The beds are dug.\nThe hedge is cut.' } as unknown as ReplyDrawn & { words: string }
    expect(faultsOf(planted).join('\n')).toMatch(/2 closed lines in one reply[\s\S]*in the middle of the reply/u)
    const bare = { parts: [{ kind: 'words', text: 'The beds are dug.', key: 'w0', n: 0 }, { kind: 'marks', items: ['<walnut-about tasks="abc-123"/>'], key: 'm0' }], fold: [], words: 'The beds are dug.' } as ReplyDrawn & { words: string }
    expect(faultsOf(bare).join('\n')).toMatch(/drawn outside the closed line/u)
  })

  it('the drawers draw one closed line per reply, after its parts', () => {
    const lines = read('web/src/components/sessions/hidden-card-lines.tsx')
    const message = read('web/src/components/sessions/SessionMessage.tsx')
    // The closed line of Walnut's own lines is drawn in one place only (ReplyOwnLines), by the reply's id.
    expect(lines.match(/testId="hidden-thread-fold"/gu)?.length).toBe(1)
    expect(lines).toMatch(/disclosureId=\{disclosureIds\.ownLines\(at\)\}/u)
    // The reply drawn in place: its parts, then its one closed line, once.
    expect(message.match(/<ReplyOwnLines /gu)?.length).toBe(1)
    expect(message).toMatch(/replyDrawnParts\.parts\.map\([\s\S]{0,600}\)\)\}\s*<ReplyOwnLines items=\{replyDrawnParts\.fold\}/u)
    // No part of a reply draws its hidden text whole any more (each would be a closed line of its own).
    expect(message.match(/<HiddenMarks [^>]*text=/gu)?.length ?? 0).toBe(1)
  })
})
