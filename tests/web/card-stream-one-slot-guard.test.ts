/**
 * GUARD: the words a session writes for a thread are drawn in the slot the stored answer takes after
 * the turn, by the same row, so the hand-over moves nothing (experiment threads_card_stream;
 * web/src/components/org/card-stream.ts). 2026-12-10, measured with a real session and in
 * tests/e2e/browser/card-stream-onscreen.spec.ts: the card without boxes drew the live words as an
 * entry list of their own after the card's entries, with his message as one "You asked" line, and the
 * stored card drew them as its newest entry, so at the turn's end the words moved down and the card
 * grew (230 to 510 px on the Org page's side bar).
 *
 * Read from the source: every component that reads the live words (useLiveWords) is one of the two
 * rows below, each mounted only inside the list that draws the stored answers in that layout:
 *   - boxes on: BoxLiveWords, in CardBoxRow, the row that draws a box's stored answer;
 *   - boxes off: ThreadReplyLive, the last row of ThreadReplyEntries' list of entries.
 * A new surface or entry kind that draws the live words anywhere else fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no use. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

/** The body of top-level function `name` in `src`, up to the next top-level declaration. */
function bodyOf(src: string, name: string): string {
  const at = src.search(new RegExp(`^(?:export\\s+)?function ${name}\\b`, 'm'))
  if (at < 0) return ''
  const rest = src.slice(at + 1)
  const next = rest.search(/^(?:export\s+)?(?:function|const|let|interface|type)\s/m)
  return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next)
}

/** Each reader of the live words, by file: the component it is, and the row and list that mount it. */
const SLOTS: Record<string, { reader: string; row: string; stored: RegExp }> = {
  [`${ORG}/thread-card-boxes.tsx`]: { reader: 'BoxLiveWords', row: 'CardBoxRow', stored: /<ThreadReplyDescription text=\{b\.text\}/ },
  [`${ORG}/thread-reply-entries.tsx`]: { reader: 'ThreadReplyLive', row: 'ThreadReplyEntries', stored: /<ThreadReplyDescription text=\{e\.text\}/ },
}

const files = walk('web/src')
const sources = new Map(files.map((f) => [f, code(f)]))

describe('the live words are drawn in the stored answer\'s slot', () => {
  it('only the two rows read the live words', () => {
    const readers = files.filter((f) => f !== `${ORG}/card-stream.ts` && /\buseLiveWords\(/.test(sources.get(f)!))
    expect(readers, 'draw the live words through the row that draws the stored answer (BoxLiveWords or ThreadReplyLive), never a slot of their own').toEqual(Object.keys(SLOTS).sort())
    expect(files.filter((f) => /\sdata-testid="org-thread-live"/.test(sources.get(f)!)), 'the live row is drawn only by those rows (a JSX attribute, not a selector that reads it)').toEqual(Object.keys(SLOTS).sort())
  })

  for (const [file, slot] of Object.entries(SLOTS)) {
    it(`${file}: ${slot.reader} is mounted only by ${slot.row}, beside the stored answer`, () => {
      const src = sources.get(file)!
      expect(bodyOf(src, slot.reader), `${slot.reader} reads the words`).toMatch(/\buseLiveWords\(/)
      // Mounted nowhere in web/src but here, and here only inside the row that draws the stored answer.
      const mounts = files.flatMap((f) => [...sources.get(f)!.matchAll(new RegExp(`<${slot.reader}\\b`, 'g'))].map(() => f))
      expect([...new Set(mounts)], `${slot.reader} is mounted in another file`).toEqual([file])
      const row = bodyOf(src, slot.row)
      expect(row, `${slot.row} mounts ${slot.reader}`).toMatch(new RegExp(`<${slot.reader}\\b`))
      expect(row, `${slot.row} draws the stored answer too`).toMatch(slot.stored)
      expect(src.replace(row, ''), `${slot.reader} is mounted outside ${slot.row}`).not.toMatch(new RegExp(`<${slot.reader}\\b`))
    })
  }

  it('the entries list draws the live row inside its own list of entries, after the stored rows', () => {
    const row = bodyOf(sources.get(`${ORG}/thread-reply-entries.tsx`)!, 'ThreadReplyEntries')
    const list = row.slice(row.indexOf('<ol className="org-thread-entries"'), row.indexOf('</ol>'))
    expect(list.indexOf('rows.map('), 'the stored rows').toBeGreaterThan(0)
    expect(list.indexOf('<ThreadReplyLive'), 'the live row, after them, inside the same list').toBeGreaterThan(list.indexOf('rows.map('))
  })

  it('the card itself never draws the live words: it hands them to its body', () => {
    const card = sources.get(`${ORG}/OrgThreads.tsx`)!
    expect(card).not.toMatch(/<ThreadReplyLive\b|<BoxLiveWords\b|\buseLiveWords\(/)
    expect(card, 'the entries get the live words').toMatch(/<ThreadReplyBody\b[^\n]*\blive=\{liveEntry/)
  })
})
