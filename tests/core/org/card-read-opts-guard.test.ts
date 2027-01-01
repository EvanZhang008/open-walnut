/**
 * Class guard (review of stage 3a, M2; src/core/org/card-read-now.ts): every reader of a reply's card
 * lines reads them with the one set of options, so an attribute a switch allows (`under`,
 * `continues`, `replaces`, state="update") is read by all of them alike, never as a broken line by
 * one while the turn's end writes it. Read from the source: each readCardTags / readCardTurn / readTurnBlocks call in
 * src/ and web/src/ passes cardReadNow(...) (a server reader: the switches now) or CARD_SHOW_READ (a
 * page that only hides or shows lines), or is an exception below with its reason. A new reader with
 * neither fails this test, and so does an exception no file has any more.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const DIRS = ['src', path.join('web', 'src')]
/** A call of a reader: its name, then "(". */
const CALL = /\b(readCardTags|readCardTurn|readTurnBlocks)\(/g
/**
 * How a reader's options come: the server's switches now (`cardReadNow(...)`, the whole argument), or,
 * only in a page under web/src, a read of every attribute (`CARD_SHOW_READ` alone: no spread, no
 * override). A server reader with CARD_SHOW_READ would read switched attributes with the switches off.
 * The live card (src/lib/card-stream.ts, a page's module: only web/src imports it) reads the same by
 * pairs, as its own `CARD_STREAM_READ`, in that file alone (stage 3d: it read by pairs only before).
 */
export function sharedOpts(file: string, opts: string): boolean {
  const o = opts.trim().replace(/,$/, '').trim()
  // cardReadNow(...) as the whole argument: its own "(" closes at the very end.
  if (o.startsWith('cardReadNow(') && o.endsWith(')') && argsAt(o, 'cardReadNow'.length).length === o.length - 'cardReadNow()'.length) return true
  if (o === 'CARD_STREAM_READ') return PAGE_READERS.includes(file)
  return o === 'CARD_SHOW_READ' && file.startsWith('web/src/')
}
/** The live card's module: shared with the web client, never read by the server. */
const STREAM_FILE = 'src/lib/card-stream.ts'
/**
 * The modules that read as the live card does: it, and the chat's thread cards (threads_chat_cards,
 * src/lib/card-chat-pieces.ts), which cut a reply into the parts the live card would show: only web/src
 * imports either (tests/web/chat-cards-reader-guard.test.ts for the second). So does the turn's fold, which keeps
 * out the replies that hold a card: from the lines alone it must name the cards those parts would (kept-cards.ts).
 */
const PAGE_READERS = [STREAM_FILE, 'src/lib/card-chat-pieces.ts', 'web/src/components/sessions/kept-cards.ts']
/** Calls that read no attribute a switch allows, or pass their caller's options on, and why. Keyed by file and the call's text. */
const EXEMPT: Readonly<Record<string, string>> = {
  'src/lib/card-tag.ts readCardTags(text).tagged': 'hasCardLine: only whether a tag is there, read or not',
  'src/lib/card-tag.ts readCardTags(m, { reply: true, ...CARD_SHOW_READ': 'cardsLeftOpen: only which cards a turn\'s openings leave open, read with the shared attributes and every line counting',
  'src/lib/card-tag.ts readCardTags(text).reacts': 'reactsIn: only the emoji on his messages, which no switch allows or refuses',
  'src/lib/card-tag.ts readCardTags(withoutCards(lines, mask), opts)': 'readCardTags itself, the text without its emoji-only lines: its caller\'s options, passed on',
  'src/lib/card-tag.ts readCardTags(text);': 'stripCardTags: the text without its tags, which a line that cannot be read leaves out too',
  'src/lib/card-turn.ts readCardTags(m, opts)': 'readCardTurn itself: its caller\'s options, passed on',
  'src/lib/card-turn.ts readCardTags(m, { ...opts, carry': 'readCardTurn itself: its caller\'s options, passed on with the carry',
  'src/lib/card-turn-blocks.ts readCardTurn(texts, opts)': 'readTurnBlocks itself: its caller\'s options, passed on',
  'src/lib/card-chat-pieces.ts readCardTags(tagOf(s), read)': 'chatCardPieces: each end line read alone with the options it is given, CARD_STREAM_READ (the live card) unless a settled reply is cut as the server filed it (CARD_FILED_READ: web chat-cards-recorded.ts, and the cut a saved row sends the phone, reply-card-places.ts)',
  'src/lib/card-chat-pieces.ts readCardTags(block!, REPLY_READ)': 'replyMerges: only which merge lines the read of each block of the reply keeps, read as the turn\'s end reads them (CARD_SHOW_READ\'s attributes and every line counting, written out), so the chat folds its cards by the merges the store makes; no line is drawn or written from it',
}

/** The argument text of the call whose "(" is at `open`. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  throw new Error(`unclosed call at ${open}`)
}

/** The second argument of a call's argument text, '' when there is none. */
function optionsOf(args: string): string {
  let depth = 0
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    else if (ch === ',' && depth === 0) return args.slice(i + 1)
  }
  return ''
}

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts'))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)))
}

/** Every reader call: its file, the call's own text as far as its line goes, and its options. */
function readerCalls(): Array<{ file: string; text: string; opts: string }> {
  const out: Array<{ file: string; text: string; opts: string }> = []
  for (const file of DIRS.flatMap(sources)) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    for (const m of src.matchAll(CALL)) {
      const lineStart = src.lastIndexOf('\n', m.index) + 1
      const line = src.slice(lineStart, src.indexOf('\n', m.index))
      // A comment or a definition names the reader without calling it.
      if (/^\s*(\*|\/\/)/.test(line) || /\bfunction\s+$/.test(src.slice(lineStart, m.index))) continue
      const open = m.index + m[1].length
      out.push({ file: file.split(path.sep).join('/'), text: src.slice(m.index, src.indexOf('\n', m.index)).trim(), opts: optionsOf(argsAt(src, open)) })
    }
  }
  return out
}

describe('every card line reader reads with the shared options', () => {
  const calls = readerCalls()

  it('finds the readers it guards', () => {
    // The turn's end, the Stop check, one matter's placing, the turn's words and the web's hidden lines.
    for (const f of ['src/core/org/reply-card.ts', 'src/core/org/reply-card-stop.ts', 'src/core/org/thread-for-now.ts', 'src/core/org/reply-card-earlier.ts', 'web/src/components/sessions/hidden-card-lines-model.ts', STREAM_FILE]) {
      expect(calls.some((c) => c.file === f), f).toBe(true)
    }
  })

  it('each passes cardReadNow(...) or CARD_SHOW_READ, or is an exception with its reason', () => {
    const exempt = (c: { file: string; text: string }) => Object.keys(EXEMPT).find((k) => { const [f, ...t] = k.split(' '); return f === c.file && c.text.startsWith(t.join(' ')) })
    const bad = calls.filter((c) => !sharedOpts(c.file, c.opts) && !exempt(c)).map((c) => `${c.file}: ${c.text}`)
    expect(bad, 'build a reader\'s options with cardReadNow (core/org/card-read-now.ts) or CARD_SHOW_READ (lib/card-tag.ts)').toEqual([])
  })

  it('the rule takes only the whole shared options, and CARD_SHOW_READ only in a page', () => {
    expect(sharedOpts('src/core/org/reply-card.ts', ' cardReadNow()')).toBe(true)
    expect(sharedOpts('src/core/org/reply-card.ts', ' cardReadNow(false)')).toBe(true)
    expect(sharedOpts('src/core/org/reply-card.ts', ' cardReadNow(a) || { said: true }')).toBe(false)
    expect(sharedOpts('web/src/components/sessions/hidden-card-lines-model.ts', ' CARD_SHOW_READ')).toBe(true)
    // A server reader reading every attribute, a spread override, or options built by hand: refused.
    expect(sharedOpts('src/core/org/reply-card.ts', ' CARD_SHOW_READ')).toBe(false)
    expect(sharedOpts('web/src/x.ts', ' { ...CARD_SHOW_READ, said: false }')).toBe(false)
    expect(sharedOpts('src/core/org/reply-card.ts', ' { ...cardReadNow(), under: true }')).toBe(false)
    expect(sharedOpts('src/core/org/reply-card.ts', ' { said: true }')).toBe(false)
    // The live card's read, in its own file only.
    expect(sharedOpts(STREAM_FILE, ' CARD_STREAM_READ')).toBe(true)
    expect(sharedOpts('src/core/org/reply-card.ts', ' CARD_STREAM_READ')).toBe(false)
    expect(sharedOpts('web/src/x.ts', ' CARD_STREAM_READ')).toBe(false)
  })

  it('the live card\'s module is a page\'s: nothing outside web/src and src/lib imports it', () => {
    const importers = DIRS.flatMap(sources).map((f) => f.split(path.sep).join('/'))
      .filter((f) => /lib\/card-stream(?:\.js)?['"]/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(importers.length).toBeGreaterThan(0)
    expect(importers.filter((f) => !f.startsWith('web/src/') && !f.startsWith('src/lib/'))).toEqual([])
  })

  it('every exception still has its call', () => {
    const left = Object.keys(EXEMPT).filter((k) => { const [f, ...t] = k.split(' '); return !calls.some((c) => c.file === f && c.text.startsWith(t.join(' '))) })
    expect(left).toEqual([])
  })
})
