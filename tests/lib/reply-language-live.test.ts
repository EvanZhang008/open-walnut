/**
 * A reply held while it streams (src/lib/reply-language-live.ts): the views that cannot take back
 * what they showed or said hold a reply that does not read in the user's language, and let it go
 * once it does, once a tool shows it was no final reply, or at the turn's end; a reply the
 * turn-end check sent back never goes out. Non-ASCII test data is written as \u escapes.
 */
import { describe, expect, it, vi } from 'vitest'

// The whole reply's hide, counted (review r3: run on every line once a thread was named).
const hideRuns = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../src/lib/internal-lines.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/internal-lines.js')>()
  return { ...real, splitInternalLines: (...a: Parameters<typeof real.splitInternalLines>) => (hideRuns.n++, real.splitInternalLines(...a)) }
})

import { LiveReplyHold, listHiddenRest, liveReplyVerdict, offLanguageStepIndices, offLanguageStepTexts, stepMissesScript, withoutOffLanguageStepRows } from '../../src/lib/reply-language-live.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'

// "The fence is up and the deer stay out now." in the user's script.
const ZH = '\u56f4\u680f\u5df2\u7ecf\u88c5\u597d\u4e86\uff0c\u73b0\u5728\u9e7f\u8fdb\u4e0d\u6765\u4e86\u3002'
/** A reply of two sentences: enough words to be known to read in his language. */
const ZH2 = ZH + ZH
const EN = 'The fence is up on all four sides and the gate closes properly now, so the deer stay out.'

/** Feeds `text` in pieces, as a stream does; returns what went out. */
function stream(h: LiveReplyHold, id: string | undefined, text: string, script: 'han' | 'latin' | null = 'han'): string {
  return (text.match(/[\s\S]{1,7}/g) ?? []).map((piece) => h.text(id, piece, script)).join('')
}

describe('the verdict on a reply so far', () => {
  it('waits for words enough, then reads it by the Stop check\'s rule', () => {
    expect(liveReplyVerdict('The fence', 'han')).toBe('wait')
    expect(liveReplyVerdict(EN, 'han')).toBe('hold')
    // One short sentence in his language is not enough yet: a reply may open so and go on in English.
    expect(liveReplyVerdict(ZH, 'han')).toBe('wait')
    expect(liveReplyVerdict(ZH2, 'han')).toBe('show')
    expect(liveReplyVerdict(`\`git log --oneline\` ${ZH2}`, 'han')).toBe('show')
    // 2026-12-02 review: a few words in his language, then English: never shown.
    expect(liveReplyVerdict(`${ZH.slice(0, 8)} ${EN}`, 'han')).not.toBe('show')
    expect(liveReplyVerdict(EN, null)).toBe('show')
    expect(liveReplyVerdict(`${EN} ${EN}`, 'latin')).toBe('show')
  })
})

describe('a reply held while it streams', () => {
  it('a reply in the user\'s language goes out once its first words show it, then as it comes', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', ZH2)).toBe(ZH2)
    expect(h.holding).toBe(false)
  })

  it('a reply that opens in his language and goes on in another shows none of it', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', `${ZH.slice(0, 8)} ${EN} ${EN}`)).toBe('')
    h.sentBack(['m1'])
    expect(h.next()).toBe('')
  })

  it('words a tool follows were no final reply: in his language they go out, in another they never do', () => {
    // 2026-12-02: 97 English progress lines in one night; his setting names the progress lines too.
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN)).toBe('')
    expect(h.holding).toBe(true)
    expect(h.toolStarts('han')).toBe('')
    expect(h.holding).toBe(false)
    // A late word of that message stays out; a phone attaching now gets none of it.
    expect(h.text('m1', ' late words of it here', 'han')).toBe('')
    expect(h.adopt('m1', EN, 'han')).toBe('')
    // The next message is judged on its own.
    expect(stream(h, 'm2', ZH2)).toBe(ZH2)
    // A short line in his language, held while too short to judge, goes out before its tool.
    const g = new LiveReplyHold()
    expect(stream(g, 'm1', ZH)).toBe('')
    expect(g.toolStarts('han')).toBe(ZH)
    // Too short to read as a language (under three words): it goes out.
    const k = new LiveReplyHold()
    expect(stream(k, 'm1', 'OK.')).toBe('')
    expect(k.toolStarts('han')).toBe('OK.')
    // With no script nothing is held at all.
    const n = new LiveReplyHold()
    expect(stream(n, 'm1', EN, null)).toBe(EN)
    expect(n.toolStarts(null)).toBe('')
    // At the turn's end (no tool after it) a reply not sent back goes out, as before.
    const t = new LiveReplyHold()
    stream(t, 'm1', EN)
    expect(t.flush()).toBe(EN)
  })

  // Review 2026-12-02: with no message id, the reply after a dropped line was taken for that line.
  it('words with no message id: the words after a dropped line are judged on their own', () => {
    const h = new LiveReplyHold()
    expect(stream(h, undefined, EN)).toBe('')
    expect(h.toolStarts('han')).toBe('')
    expect(stream(h, undefined, ZH2)).toBe(ZH2)
  })

  it('words partly shown already go out in full before the tool', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', ZH2)).toBe(ZH2)
    const more = ` ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN}`
    const out = stream(h, 'm1', more)
    expect(out + h.toolStarts('han')).toBe(more)
  })

  it('a reply the check sent back never goes out, nor a late word of it; its rewrite does', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN)).toBe('')
    h.sentBack(['m1'])
    expect(h.text('m1', ' and more words of it', 'han')).toBe('')
    expect(stream(h, 'm2', ZH2)).toBe(ZH2)
    expect(h.next()).toBe('')
  })

  it('a send-back that names no message drops the reply held now', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', EN)
    h.sentBack([])
    expect(h.flush()).toBe('')
    expect(h.text('m1', ' late', 'han')).toBe('')
  })

  it('words with no message id: a send-back drops them, the rewrite is judged on its own', () => {
    const h = new LiveReplyHold()
    expect(stream(h, undefined, EN)).toBe('')
    h.sentBack([])
    expect(stream(h, undefined, ZH2)).toBe(ZH2)
  })

  it('another message after a reply judged missing, with no tool between: the reply was held at the turn end, it is dropped', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', EN)
    expect(h.text('m2', ZH2, 'han')).toBe(ZH2)
    expect(h.isSentBack('m1')).toBe(true)
    expect(h.text('m1', ' late', 'han')).toBe('')
  })

  it('another message after a reply too short to judge lets that one go first', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', 'Checking now.')
    expect(h.text('m2', ZH2, 'han')).toBe(`Checking now.${ZH2}`)
  })

  it('a phone that attaches part way gets only what is known to stay; the rest goes out on the stream', () => {
    const h = new LiveReplyHold()
    expect(h.adopt('m1', EN, 'han')).toBe('')
    expect(h.text('m1', ' More words.', 'han')).toBe('')
    expect(h.flush()).toBe(`${EN} More words.`)
    // A second phone while the stream already holds part of the reply: the shown part only.
    const g = new LiveReplyHold()
    expect(g.text('m2', ZH2, 'han')).toBe(ZH2)
    expect(g.adopt('m2', ZH2, 'han')).toBe(ZH2)
    const k = new LiveReplyHold()
    stream(k, 'm3', EN)
    expect(k.adopt('m3', EN, 'han')).toBe('')
    expect(k.adopt('m4', ZH2, 'han')).toBe(ZH2)
  })

  it('the turn ended without a send-back: the held words go out, and the next turn starts afresh', () => {
    const h = new LiveReplyHold()
    stream(h, 'm1', 'Done here.')
    expect(h.next()).toBe('Done here.')
    expect(h.currentId).toBeUndefined()
  })

  it('a reply that turns to another language part way is held from there', () => {
    const h = new LiveReplyHold()
    const shown = stream(h, 'm1', ZH2)
    expect(shown).toBe(ZH2)
    // 30 Chinese characters: past about 120 English words the reply no longer reads in his language.
    const more = ` ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN} ${EN}`
    const out = stream(h, 'm1', more)
    expect(out.length).toBeLessThan(more.length)
    expect(h.holding).toBe(true)
    expect(out + h.flush()).toBe(more)
  })

  it('with no script nothing is held', () => {
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', EN, null)).toBe(EN)
  })
})

describe('the words of a reply sent back that a view already showed', () => {
  // 2026-12-14: a reply in the user's language shows as it streams; the readback check may still send it back.
  it('names what was shown of the reply judged now, once, and nothing of another reply', () => {
    const h = new LiveReplyHold()
    expect(h.text('m1', 'The gate fails because ', null)).toBe('The gate fails because ')
    expect(h.text('m1', 'the hinge is rusted.', null)).toBe('the hinge is rusted.')
    expect(h.shownOfSentBack(['m0'])).toBe('')
    expect(h.shownOfSentBack(['m1'])).toBe('The gate fails because the hinge is rusted.')
    h.sentBack(['m1'])
    expect(h.shownOfSentBack(['m1'])).toBe('')
    expect(h.text('m1', ' A late word.', null)).toBe('')
    expect(h.text('m2', 'Not known yet.', null)).toBe('Not known yet.')
    expect(h.shownOfSentBack(['m1'])).toBe('')
  })

  // Review 2026-12-14: a phone that attached part way through drew the reply's beginning from its
  // snapshot; only the words that streamed after it were named, so the beginning stayed on screen.
  it('names the whole reply when a view opened part way through it, with nothing to hold', () => {
    const h = new LiveReplyHold()
    expect(h.adopt('m1', 'The gate fails because ', null)).toBe('The gate fails because ')
    expect(h.text('m1', 'the hinge is rusted.', null)).toBe('the hinge is rusted.')
    expect(h.shownOfSentBack(['m1'])).toBe('The gate fails because the hinge is rusted.')
  })

  it('reads again the words it missed while no view listened, when one opens on the same reply', () => {
    const h = new LiveReplyHold()
    expect(h.text('m1', 'The gate fails ', null)).toBe('The gate fails ')
    // 'because the hinge ' came while no phone was attached; the next snapshot holds it.
    expect(h.adopt('m1', 'The gate fails because the hinge ', null)).toBe('The gate fails because the hinge ')
    expect(h.text('m1', 'is rusted.', null)).toBe('is rusted.')
    expect(h.shownOfSentBack(['m1'])).toBe('The gate fails because the hinge is rusted.')
    // A snapshot shorter than what streamed (the buffer keeps back a tag being written) changes nothing.
    expect(h.adopt('m1', 'The gate fails because the hinge is', null)).toBe('The gate fails because the hinge is')
    expect(h.shownOfSentBack(['m1'])).toBe('The gate fails because the hinge is rusted.')
  })

  it('takes words with no message id for the reply the check judged, once', () => {
    const h = new LiveReplyHold()
    expect(h.text(undefined, 'The gate fails because the hinge is rusted.', null)).toBe('The gate fails because the hinge is rusted.')
    expect(h.shownOfSentBack([])).toBe('The gate fails because the hinge is rusted.')
    h.sentBack([])
    expect(h.shownOfSentBack([])).toBe('')
  })

  it('leaves out the words still held: they never went out', () => {
    const h = new LiveReplyHold()
    // English words under a Han script wait, then are held.
    expect(h.text('m1', 'The fence is up on all four sides and the gate closes properly now.', 'han')).toBe('')
    expect(h.shownOfSentBack(['m1'])).toBe('')
    expect(new LiveReplyHold().shownOfSentBack(['m1'])).toBe('')
  })
})

describe('a progress line in another language (words a tool call follows)', () => {
  it('reads three words or more with none in his script, or the Stop check\'s rule, as missing', () => {
    expect(stepMissesScript('Running the tests now.', 'han')).toBe(true)
    expect(stepMissesScript('Review found 1 high and 4 medium issues. Fixing them now, starting with the server side.', 'han')).toBe(true)
    expect(stepMissesScript(EN, 'han')).toBe(true)
    // Too short to tell, code only, or in his script.
    expect(stepMissesScript('OK.', 'han')).toBe(false)
    expect(stepMissesScript('`bun run test`', 'han')).toBe(false)
    expect(stepMissesScript(ZH, 'han')).toBe(false)
    expect(stepMissesScript(`${ZH} \`git log\``, 'han')).toBe(false)
    // Mostly his script with a term or two in another.
    expect(stepMissesScript(`${ZH} Playwright`, 'han')).toBe(false)
    // The other direction, and no setting.
    expect(stepMissesScript(ZH2, 'latin')).toBe(true)
    expect(stepMissesScript(EN, 'latin')).toBe(false)
    expect(stepMissesScript(EN, null)).toBe(false)
  })

  it('a stream\'s blocks: only main-lane text a tool call follows', () => {
    const blocks = [
      { type: 'user_line' },
      { type: 'text', content: EN },
      { type: 'thinking', content: 'x' },
      { type: 'tool_call' },
      { type: 'text', content: ZH },
      { type: 'tool_call' },
      { type: 'text', content: 'Subagent words in English here.', parentToolUseId: 't1' },
      { type: 'tool_call', parentToolUseId: 't1' },
      { type: 'text', content: EN },
      { type: 'permission' },
      { type: 'text', content: EN },
    ]
    // A line the person sent mid-turn between the words and their tool changes nothing.
    expect(offLanguageStepIndices([{ type: 'text', content: EN }, { type: 'user_line' }, { type: 'tool_call' }], 'han')).toEqual([0])
    // The last text is the turn's reply so far (the Stop check judges it), never a step.
    expect(offLanguageStepIndices(blocks, 'han')).toEqual([1, 8])
    expect(offLanguageStepIndices(blocks, null)).toEqual([])
  })

  it('transcript rows: an assistant text row a tool row follows (thinking passed over)', () => {
    const rows = [
      { role: 'user', text: 'How did it go?' },
      { role: 'assistant', text: EN },
      { role: 'assistant', text: 'Bash', kind: 'tool' },
      { role: 'assistant', text: 'thinking', kind: 'thinking' },
      { role: 'assistant', text: ZH },
      { role: 'assistant', text: 'Read', kind: 'tool' },
      { role: 'assistant', text: EN },
    ]
    const kept = withoutOffLanguageStepRows(rows, 'han')
    expect(kept.map((r) => r.text)).toEqual(['How did it go?', 'Bash', 'thinking', ZH, 'Read', EN])
    expect(withoutOffLanguageStepRows(rows, null)).toBe(rows)
    const none = rows.slice(4)
    expect(withoutOffLanguageStepRows(none, 'han')).toBe(none)
    // A line with a translation shows that instead (core/sessions/step-translate.ts); the lines to translate.
    expect(offLanguageStepTexts(rows, 'han')).toEqual([EN])
    expect(withoutOffLanguageStepRows(rows, 'han', (t) => t === EN ? ZH : undefined).map((r) => r.text)).toEqual(['How did it go?', ZH, 'Bash', 'thinking', ZH, 'Read', EN])
    // The dropped line, once, for a view that shows it translated.
    const h = new LiveReplyHold()
    stream(h, 'm9', EN)
    expect(h.toolStarts('han')).toBe('')
    expect(h.takeDropped()).toBe(EN)
    expect(h.takeDropped()).toBeUndefined()
  })
})

const chunked = (h: LiveReplyHold, id: string, text: string, size: number) => {
  let out = ''
  for (let i = 0; i < text.length; i += size) out += h.text(id, text.slice(i, i + size), null)
  return out
}

describe('threads_list_hidden: a reply holding an agent\'s own thread list (the same hold)', () => {
  const LIST = 'The beds are dug.\n\nth-00000000aa01: needs | wire or wood for the trellis | unknown\nth-00000000aa02: answered | seeds ordered | unknown'

  it('off (the default), nothing changes: the list streams out as written', () => {
    expect(liveReplyVerdict(LIST, null)).toBe('show')
    expect(liveReplyVerdict(LIST, null, false)).toBe('show')
    const h = new LiveReplyHold()
    expect(stream(h, 'm1', LIST, null) + h.flush()).toBe(LIST)
    const off = new LiveReplyHold(() => false)
    expect(stream(off, 'm1', LIST, null) + off.flush()).toBe(LIST)
  })

  it('on, the list is held: never a raw id out, dropped when the Stop check sends it back', () => {
    expect(liveReplyVerdict(LIST, null, true)).toBe('hold')
    const h = new LiveReplyHold(() => true)
    const out = stream(h, 'm1', LIST, null)
    expect(out).not.toContain('th-')
    expect(out).toBe('The beds are dug.\n\n')
    h.sentBack(['m1'])
    expect(h.flush()).toBe('')
    // The rewrite streams out once it holds no list.
    expect(stream(h, 'm2', 'The beds are dug, and the seeds are ordered.', null) + h.flush()).toBe('The beds are dug, and the seeds are ordered.')
  })

  it('on, a reply the turn ends on with its list still in it goes out with its list lines hidden', () => {
    const h = new LiveReplyHold(() => true)
    const out = stream(h, 'm1', LIST, null) + h.flush()
    // The blank line after the words that showed went out before the list began.
    expect(out).toBe('The beds are dug.\n\n')
    // A list that is the whole answer stays, as words: no id, state word or field separator (lib/thread-list-lines.ts).
    const whole = new LiveReplyHold(() => true)
    const said = stream(whole, 'm1', 'th-00000000aa01: needs | trellis | unknown\nth-00000000aa02: working | seeds | unknown', null) + whole.flush()
    expect(said).toBe('trellis\nseeds')
  })

  it('on, prose naming a thread is no list: it streams out (its line waits only for its end)', () => {
    const prose = 'Garden lights (th-00000000aa04): working on the wiring now, half done.\nNext I water them.'
    const h = new LiveReplyHold(() => true)
    const out = stream(h, 'm1', prose, null)
    expect(out.startsWith('Garden lights (th-00000000aa04): working on the wiring now, half done.\n')).toBe(true)
    expect(out + h.flush()).toBe(prose)
  })

  it('on, with a language hold too: the list is held after words in his language showed', () => {
    const h = new LiveReplyHold(() => true)
    const text = `${ZH2}\n\nth-00000000aa01: needs | wire or wood | unknown\nth-00000000aa02: answered | seeds | unknown`
    const out = stream(h, 'm1', text, 'han')
    expect(out).not.toContain('th-')
    expect((out + h.flush()).trimEnd()).toBe(ZH2)
  })

  it('on, a view opening part way through a list reply draws none of it', () => {
    const h = new LiveReplyHold(() => true)
    expect(h.adopt('m1', LIST, null)).toBe('')
    expect(h.flush()).toBe('The beds are dug.')
  })

  it('on, a list that is the whole answer is held live too, and let go without raw ids (review r2)', () => {
    const whole = '- th-1a2b3c4d: working | login fix | unknown\n- th-5e6f7a8b: needs | pick the database | unknown'
    expect(liveReplyVerdict(whole, null, true)).toBe('hold')
    const h = new LiveReplyHold(() => true)
    const live = chunked(h, 'm1', whole, 3)
    expect(live).toBe('')
    expect(h.flush()).toBe('- login fix\n- pick the database')
    const lead = new LiveReplyHold(() => true)
    const text = 'Here is where your threads stand.\n\n- th-1a2b3c4d: working | login fix\n- th-5e6f7a8b: needs | pick'
    const said = chunked(lead, 'm1', text, 3)
    expect(said).toBe('Here is where your threads stand.\n\n')
    expect(said + lead.flush()).toBe('Here is where your threads stand.\n\n- login fix\n- pick')
  })

  it('on, a list he asked for held only for its ids goes out when another message follows (it is never sent back)', () => {
    const h = new LiveReplyHold(() => true)
    expect(chunked(h, 'm1', '- th-1a2b3c4d: working | login fix | unknown', 5)).toBe('')
    expect(h.text('m2', 'And the beds are dug.', null)).toBe('- login fix' + 'And the beds are dug.')
    expect(h.isSentBack('m1')).toBe(false)
  })

  it('on, a list mark that came in alone waits with the line: no empty bullet while the list is held', () => {
    const v = 'The beds are dug.\n\n- th-1a2b3c4d: needs | wire or wood | unknown\n- th-5e6f7a8b: answered | title Seeds | ordered | unknown\n'
    const h = new LiveReplyHold(() => true)
    const out = chunked(h, 'm1', v, 7) + h.flush()
    expect(out).toBe('The beds are dug.\n\n')
  })
})

describe('threads_list_hidden: the live end lets no raw id out, token by token too (review r3)', () => {
  const A = 'th-1a2b3c4d', B = 'th-5e6f7a8b'
  // Pieces as a model streams them: a number apart from its mark, "Thread" apart from the id.
  const TOKENS: Record<string, string[]> = {
    numbered: ['The', ' beds', ' are', ' dug', '.', '\n\n', '1', '.', ' th', '-', '1a2b', '3c4d', ':', ' needs', ' |', ' wire', ' or', ' wood', ' |', ' unknown', '\n', '2', '.', ' th', '-', '5e6f', '7a8b', ':', ' working', ' |', ' seeds', ' |', ' unknown'],
    threadWord: ['Done', '.', '\n\n', '-', ' Thread', ' th', '-', '1a2b', '3c4d', ':', ' needs', ' |', ' pick', ' |', ' unknown'],
  }
  const TEXTS: Record<string, string> = {
    titleFirst: `Done.\n\n- Garden lights (${A}): working | wiring | unknown\n- Seeds (${B}): needs | pick | unknown`,
    headed: `Done with it.\n\nThreads:\n- ${A}: done | x | unknown\n- ${B}: needs | y | unknown`,
    nested: `Steps:\n1. Wire the lights\n   - ${A}: working | wiring | unknown\n2. Plant seeds`,
    wrapped: `The beds are dug.\n\n<walnut-turn-status>\n- ${A} \u00b7 waiting \u00b7 the trellis wood is on order\n- ${B} \u00b7 waiting \u00b7 pick the seed mix\n</walnut-turn-status>`,
    backtick: `Done.\n\n- \`${A}\`: needs | pick | unknown`,
  }
  const runs: Array<[string, string[]]> = Object.entries(TOKENS)
  for (const [k, v] of Object.entries(TEXTS)) for (const size of [1, 3, 7]) runs.push([`${k} in pieces of ${size}`, v.match(new RegExp(`[\\s\\S]{1,${size}}`, 'gu'))!])
  for (const [label, pieces] of runs) {
    it(label, () => {
      const full = pieces.join('')
      const h = new LiveReplyHold(() => true)
      let live = ''
      for (const p of pieces) {
        live += h.text('m1', p, null)
        expect(live, `after ${JSON.stringify(p)}`).not.toMatch(/th-[0-9a-f]|Thread|\(\s*$/u)
      }
      live += h.flush()
      expect(live).not.toMatch(/th-[0-9a-f]/u)
      // What went out live is what the history shows: no `1`, `- Thread`, `- <title> (`, `Threads:`
      // or empty wrapper left over, and an item under a list keeps its own indent.
      expect(live.trimEnd()).toBe(stripTurnMarker(full, false, true))
    })
  }

  // Review listkept r1 M1: a wrapper tag a session made up around its list went out live before the list's first line
  // ended, so the phone, the lane, the quick box and voice read `<garden-status>`.
  it('a made-up wrapper around the list never goes out live, nor a tag as far as it has come: it waits with the list', () => {
    const full = `The trellis wood is cut.\n\n<garden-status>\n- ${A}: answered | the wood is cut | known\n- Rain barrel (${B}): waiting | the lid is on order | unknown\n</garden-status>\n\nThat is all for today.`
    for (const size of [1, 3, 6, 7]) {
      const h = new LiveReplyHold(() => true)
      let live = ''
      for (const p of full.match(new RegExp(`[\\s\\S]{1,${size}}`, 'gu'))!) {
        live += h.text('m1', p, null)
        expect(live, `pieces of ${size}, after ${JSON.stringify(p)}`).not.toMatch(/<|th-[0-9a-f]/u)
      }
      expect(live).toBe('The trellis wood is cut.\n\n')
    }
    // A tag that wraps no list goes out once a line of words follows it.
    const notes = 'Notes.\n\n<garden-notes>\nThe beds are dug.\nThe hose is mended'
    expect(chunked(new LiveReplyHold(() => true), 'm1', notes, 4)).toBe(notes)
  })

  it('the held words are each judged as a whole line, the first with the part of it that showed', () => {
    const full = `The beds are dug.\n\n1. ${A}: needs | wire or wood | unknown\n2. ${B}: working | seeds | unknown`
    const shownLen = 'The beds are dug.\n\n1'.length
    expect(listHiddenRest(full, full.slice(shownLen))).toBe('')
    const more = `${full}\nAnd the hose is fixed.`
    expect(listHiddenRest(more, more.slice(shownLen))).toBe('\nAnd the hose is fixed.')
  })

  it('a long reply naming a thread early runs the whole reply\'s hide only for a list line', () => {
    const lines = Array.from({ length: 400 }, (_v, i) => `Line ${i}: the beds, the seeds and the watering, nothing more.`)
    const text = [`Status: ${A} is the trellis thread.`, ...lines].join('\n')
    const h = new LiveReplyHold(() => true)
    hideRuns.n = 0
    expect(chunked(h, 'm1', text, 23) + h.flush()).toBe(text)
    expect(hideRuns.n).toBe(0)
    // A list line in it: judged once it ends (two strips: the view on and off), then held.
    const listed = `${text}\n- ${B}: needs | pick | unknown\n${lines.slice(0, 50).join('\n')}`
    const g = new LiveReplyHold(() => true)
    hideRuns.n = 0
    const out = chunked(g, 'm1', listed, 23)
    expect(out).not.toContain(B)
    expect(hideRuns.n).toBeLessThanOrEqual(2)
  })
})

