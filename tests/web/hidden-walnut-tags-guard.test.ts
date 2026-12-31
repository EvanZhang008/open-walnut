/**
 * The class guard of Walnut's own tags drawn in place (experiment chat_hidden_parts; 2026-12-15: a
 * reply's tasks line, `<walnut-about .../>`, stood raw between two folded card lines). With hidden
 * parts shown, no line that is one of Walnut's tags is drawn raw in a reply: each sits inside a
 * closed fold line that opens to it (hidden-card-lines-model.ts hiddenRuns), and that line's words
 * name what it holds (foldWords). The members are read from the source, so a NEW tag fails here:
 *   1. every tag name the shared reply readers read (the modules of tests/lib/card-tag-readers-guard.test.ts)
 *      has words of its own in FOLD_TAG_KINDS, or is listed below with why it is no line of a reply;
 *   2. every named tag has samples here, and each, written in the shapes a session writes a reply
 *      (alone, after words, between card lines, before the turn-end marker), goes the way the chat
 *      takes it (the server's split, the client's strip, the cut into parts, replyDrawn) and is hidden and
 *      in the reply's one closed line,
 *      never a mark, under its own words, never "other Walnut lines";
 *   3. the tags the shared patterns read by form, whatever their name (a wrapper around a thread
 *      block, a self-closing tag), fold too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { splitInternalLines } from '../../src/lib/internal-lines'
import { hiddenLinesOf, replyPartsOf } from '../../src/lib/reply-parts'
import { LEGACY_NO_ACTION_TAG, NO_ACTION_TAG, stripTurnMarker } from '../../src/lib/turn-end-marker'
import { CARD_TAG_NAME } from '../../src/lib/card-tag'
import { quotedStrings } from '../helpers/source-literals'
import { FOLD_TAG_KINDS, foldKindOf, foldWords, hiddenRuns, replyDrawn, walnutTagOf } from '../../web/src/components/sessions/hidden-card-lines-model'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The shared reply readers, as the card line's class guard lists them: one list, read from there. */
const READERS_GUARD = read('tests/lib/card-tag-readers-guard.test.ts')
const MODULES: string[] = quotedStrings(/^const MODULES = \[([^\]]+)\]/mu.exec(READERS_GUARD)?.[1] ?? '')
/** Code lines only: a comment explains, it reads nothing. */
const code = (file: string) => read(file).split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/u.test(l)).join('\n')
/** Every tag name a source reads: in a pattern or a string, `<walnut-x` or `'walnut-x'`. */
const tagNames = (src: string) => [...src.matchAll(/(?:<\\?\/?|['"`])(walnut-[a-z0-9-]*[a-z0-9])/giu)].map((m) => m[1].toLowerCase())

/**
 * Each tag's kind as the closed line counts it: FOLD_TAG_KINDS, and the card line, which the shared
 * parser reads (hasCardLine) and counts as a thread line, so no web file names its tag
 * (tests/web/chat-cards-reader-guard.test.ts).
 */
const KINDS: Readonly<Record<string, string>> = { ...FOLD_TAG_KINDS, [CARD_TAG_NAME]: 'thread' }

/** Names those modules hold that are no line of a reply, with why. */
const NOT_A_REPLY_TAG: Record<string, string> = {
  'walnut-c': 'the first letters of walnut-card while it streams (card-tag.ts OWN_START): held back, never drawn',
  'walnut-message': 'the envelope of a message he or a peer sent (message-about.ts reads its from-task): never a line of a reply',
  'walnut-ask-answer': 'a tag around words that a client reads back from the text as served (internal-lines.ts CLIENT_READ_TAGS): it stays in the words',
  'walnut-choice': 'a tag around words that a client reads back from the text as served (internal-lines.ts CLIENT_READ_TAGS): it stays in the words',
  'walnut-task': 'a tag around words that a client reads back from the text as served (internal-lines.ts CLIENT_READ_TAGS): it stays in the words',
}

/** Each named tag as a session writes it in a reply, and where in a reply its reader reads it. */
type Place = 'end' | 'mid' | 'start'
const SAMPLES: Record<string, { tags: string[]; places: Place[] }> = {
  'walnut-card': { tags: ['<walnut-card open="th-0a1b2c3d4e5f"/>', '<walnut-card thread="th-0a1b2c3d4e5f" state="working" latest="seeds next"/>', '<walnut-card thread="th-1b2c3d4e5f60" merge="th-0a1b2c3d4e5f"/>', '<walnut-card\n  thread="th-0a1b2c3d4e5f"\n  state="done"\n/>'], places: ['end', 'mid', 'start'] },
  // Read among a reply's last lines, before or after the turn-end marker (message-about.ts).
  'walnut-about': { tags: ['<walnut-about tasks="abc-123"/>', '<walnut-about tasks="abc-123,def-456"/>'], places: ['end', 'mid'] },
  // Read as the last line only (turn-end-marker.ts).
  'walnut-turn': { tags: [NO_ACTION_TAG, LEGACY_NO_ACTION_TAG], places: ['end'] },
  'walnut-answer': { tags: ['<walnut-answer>', '<walnut-answer/>'], places: ['end', 'mid', 'start'] },
}

const WORDS = 'The beds are dug.'
const END = '<walnut-card thread="th-2c3d4e5f6071" state="answered" latest="the hedge is cut"/>'
const NEXT = '<walnut-card thread="th-3d4e5f607182" state="working"/>'
/** A reply holding one tag, in the shapes a session writes one, at the places its reader reads it. */
const SHAPES: Record<Place, Array<(tag: string) => string>> = {
  end: [(t) => t, (t) => `${WORDS}\n${t}`, (t) => `${WORDS}\n\n${t}`, (t) => `${WORDS}\n${END}\n${t}`],
  mid: [(t) => `${WORDS}\n${END}\n${t}\n${NEXT}`, (t) => `${WORDS}\n${t}\n${NO_ACTION_TAG}`],
  start: [(t) => `${t}\n${WORDS}`],
}

/**
 * A reply as the chat draws its hidden lines in place (SessionMessage.tsx hiddenParts and
 * replyDrawnParts): the server's split, the client's own strip, the reply cut where they hide
 * something, drawn by replyDrawn. Each drawn run: the marks where they were written, unfolded, and the
 * reply's one closed line, folded; and the same for the lines drawn after the words when no written
 * copy places them (HiddenMarks given text).
 */
function drawnRuns(raw: string) {
  const shown = stripTurnMarker(raw)
  const known = [splitInternalLines(raw).hidden ?? '', hiddenLinesOf(raw, shown)].join('\n').split('\n').map((l) => l.trim()).filter(Boolean)
  const parts = replyPartsOf(raw, shown, (line) => known.includes(line.trim()))
  const runsOf = (d: ReturnType<typeof replyDrawn>) => [
    ...d.parts.flatMap((p) => (p.kind === 'marks' ? [{ folded: false, items: p.items }] : [])),
    ...(d.fold.length ? [{ folded: true, items: d.fold }] : []),
  ]
  return { shown, runs: [...runsOf(replyDrawn(parts)), ...runsOf(replyDrawn([{ hidden: true, text: known.join('\n') }]))] }
}

describe('no line that is one of Walnut\'s tags is drawn raw in a reply (experiment chat_hidden_parts)', () => {
  it('every tag name the shared reply readers read has words of its own, or is listed with why it is no line of a reply', () => {
    expect(MODULES.length, 'the reader modules, from tests/lib/card-tag-readers-guard.test.ts').toBeGreaterThan(10)
    const names = [...new Set(MODULES.flatMap((f) => tagNames(code(f))))].sort()
    expect(names).toEqual(expect.arrayContaining(['walnut-about', 'walnut-card', 'walnut-turn']))
    const unnamed = names.filter((n) => !KINDS[n] && !NOT_A_REPLY_TAG[n])
    expect(unnamed, 'a new tag the server reads from a reply: give it a kind in FOLD_TAG_KINDS (hidden-card-lines-model.ts) with words of its own, or list it here with why it is no line of a reply').toEqual([])
    // A listed name no reader holds any more goes from the list.
    expect(Object.keys(NOT_A_REPLY_TAG).filter((n) => !names.includes(n))).toEqual([])
  })

  it('every named tag has samples that read as it', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(KINDS).sort())
    for (const [name, { tags }] of Object.entries(SAMPLES)) for (const t of tags) expect(walnutTagOf(t), t).toBe(name)
  })

  for (const [name, { tags, places }] of Object.entries(SAMPLES)) {
    it(`${name}: in every shape of a reply it is hidden and folded, under its own words`, () => {
      for (const tag of tags) {
        for (const raw of places.flatMap((p) => SHAPES[p].map((shape) => shape(tag)))) {
          const { shown, runs } = drawnRuns(raw)
          const first = tag.split('\n')[0].trim()
          expect(shown.split('\n').map((l) => l.trim()), `${name} stays in the words of: ${raw}`).not.toContain(first)
          let held = 0
          for (const run of runs) {
            for (const item of run.items) {
              if (walnutTagOf(item) === null) continue
              expect(run.folded, `a tag of Walnut's drawn bare: ${item}\n  of: ${raw}`).toBe(true)
              if (item.trim().startsWith(first)) held++
            }
            if (run.folded) {
              const words = foldWords(run.items)
              expect(words.label, raw).not.toMatch(/<|th-|\||other Walnut/u)
              expect(words.about.length, raw).toBeGreaterThan(20)
            }
          }
          expect(held, `${name} is in no closed line of: ${raw}`).toBeGreaterThan(0)
          expect(foldKindOf(tag), tag).toBe(KINDS[name])
        }
      }
    })
  }

  it('a tag the shared patterns read by its form, whatever its name, folds too', () => {
    const block = '<walnut-turn-status>\nth-0a1b2c3d4e5f: done | the hedge is cut | known\n</walnut-turn-status>'
    for (const raw of [`${WORDS}\n\n${block}`, `${WORDS}\n${block}\n<walnut-about tasks="abc-123"/>`]) {
      const { runs } = drawnRuns(raw)
      const bare = runs.filter((r) => !r.folded).flatMap((r) => r.items).filter((i) => walnutTagOf(i) !== null)
      expect(bare, raw).toEqual([])
      expect(runs.some((r) => r.folded && r.items.includes('<walnut-turn-status>')), raw).toBe(true)
    }
    // A self-closing tag of Walnut's no reader names: folded, counted as other Walnut lines.
    expect(hiddenRuns(['<walnut-pond depth="2"/>'])).toEqual([{ folded: true, items: ['<walnut-pond depth="2"/>'] }])
    expect(foldKindOf('<walnut-pond depth="2"/>')).toBe('tag')
  })
})
