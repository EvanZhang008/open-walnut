/**
 * Two classes, enumerated from web/src (2026-11-29: the user keeps the developer switch on and asked
 * for each thread's id on its card; 2026-11-30: the hidden card lines read as the session wrote
 * them, with only their thread ids a link):
 *  1. A reader of a reply's hidden text never draws a card line without its id links: the fold's
 *     block (`chat-hidden-lines`) is drawn by hidden-card-lines.tsx alone, and every file that
 *     computes hidden lines (hiddenLinesOf) hands them to the fold, whose body is HiddenCardLines.
 *  2. Every kind of thread card (an `<li data-testid="org-thread">`) mounts ThreadIdMark, except
 *     the one-line fold, whose line has no room for it (FOLDED_LINE).
 * The model's own tests are tests/web/hidden-card-lines.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')
const rel = (f: string) => path.relative(ROOT, f)

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(tsx?)$/.test(e.name)) out.push(p)
  }
  return out
}

const files = sources(WEB).map((f) => ({ file: rel(f), text: fs.readFileSync(f, 'utf8') }))
const ROWS = 'web/src/components/sessions/hidden-card-lines.tsx'
/** A card folded to one line by its x: its state, title and Show, no room for an id. */
const FOLDED_LINE = 'web/src/components/org/thread-fold.tsx'

describe('a reply\'s hidden text keeps its card lines raw, with their thread ids linked', () => {
  it('only hidden-card-lines.tsx draws the fold\'s block', () => {
    const drawers = files.filter((f) => /className=["{`][^>]*\bchat-hidden-lines\b/.test(f.text)).map((f) => f.file)
    expect(drawers).toEqual([ROWS])
  })

  it('every file that computes hidden lines hands them to the fold, and the fold mounts the lines', () => {
    const readers = files.filter((f) => /\bhiddenLinesOf\(|\bmessage\.hidden\b/.test(f.text) && !f.file.startsWith('web/src/utils/'))
    expect(readers.length).toBeGreaterThan(0)
    for (const r of readers) expect(r.text, `${r.file} renders HiddenLinesFold`).toMatch(/<HiddenLinesFold\b/)
    const msg = files.find((f) => f.file === 'web/src/components/sessions/SessionMessage.tsx')!.text
    const fold = msg.slice(msg.indexOf('export function HiddenLinesFold('))
    const body = fold.slice(0, fold.indexOf('\n}\n'))
    expect(body).toMatch(/<HiddenCardLines text=\{text\} \/>/)
    expect(body).not.toMatch(/>\{text\}</)
    // His message he only typed says where Walnut filed it, with the same switch (FiledThreadLine).
    // ...with the message's time, so a thread the list does not hold yet reads as not placed (filedRow).
    expect(msg).toMatch(/<FiledThreadLine hints=\{message\.hints\} sentAt=\{message\.timestamp\} \/>/)
  })

  it('hidden parts drawn in place (experiment chat_hidden_parts) come from the same file, ids linked the same way', () => {
    const drawers = files.filter((f) => /className=["{`][^>]*\bchat-hidden-mark\b/.test(f.text)).map((f) => f.file)
    expect(drawers).toEqual([ROWS])
    const readers = files.filter((f) => /\breplyPartsOf\(/.test(f.text) && !f.file.startsWith('web/src/utils/'))
    expect(readers.length).toBeGreaterThan(0)
    for (const r of readers) expect(r.text, `${r.file} renders HiddenMarks`).toMatch(/<HiddenMarks\b/)
    const lines = files.find((f) => f.file === ROWS)!.text
    const marks = lines.slice(lines.indexOf('export function HiddenMarks('), lines.indexOf('export function FiledThreadLine'))
    expect(marks).toMatch(/<HiddenPieces text=\{item\} unbroken \/>/)
    expect(marks).not.toMatch(/>\{item\}</)
  })

  it('the ids use the shared parser and the thread line\'s own way of opening a thread', () => {
    const model = files.find((f) => f.file === 'web/src/components/sessions/hidden-card-lines-model.ts')!.text
    expect(model).toMatch(/from '@open-walnut\/card-tag'/)
    expect(model).not.toMatch(/walnut-card/)
    const lines = files.find((f) => f.file === ROWS)!.text
    const fold = lines.slice(lines.indexOf('export function HiddenCardLines('), lines.indexOf('export function FiledThreadLine'))
    expect(fold).toMatch(/<ThreadOpenLink key=\{i\} bare\b/)
    // The text is the session's own: no title, state word or id row is drawn beside it.
    expect(fold).not.toMatch(/<ThreadIdMark\b|<svg\b|askThreadFocus|useOpenThread/)
    expect(lines).not.toMatch(/askThreadFocus|useOpenThread/)
  })
})

describe('every kind of thread card shows its id with the switch on', () => {
  const cards = files.filter((f) => /<li\b[^>]*data-testid="org-thread"/.test(f.text)).map((f) => f.file).sort()

  it('the card kinds are found', () => {
    expect(cards).toEqual(expect.arrayContaining(['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/PoppedThreadCard.tsx', FOLDED_LINE]))
  })

  it.each(cards.filter((f) => f !== FOLDED_LINE))('%s mounts ThreadIdMark', (file) => {
    expect(files.find((f) => f.file === file)!.text).toMatch(/<ThreadIdMark id=\{t\.id\}/)
  })

  it('the id is a control of its own, never inside the card head\'s button', () => {
    const threads = files.find((f) => f.file === 'web/src/components/org/OrgThreads.tsx')!.text
    const head = threads.slice(threads.indexOf('className="org-thread-head"'))
    expect(head.slice(0, head.indexOf('</div>'))).not.toMatch(/ThreadIdMark/)
  })

  it('every use of the mark jumps to its thread: it names the node that keeps it, or its own way to open it', () => {
    const uses = files.flatMap((f) => [...f.text.matchAll(/<ThreadIdMark\b[^>]*>/g)].map((m) => ({ file: f.file, tag: m[0] })))
    expect(uses.map((u) => u.file).sort()).toEqual([
      'web/src/components/org/MergedThreadRow.tsx',
      'web/src/components/org/OrgThreads.tsx',
      'web/src/components/org/PoppedThreadCard.tsx',
      'web/src/components/org/thread-light-details.tsx',
      'web/src/components/sessions/hidden-card-lines.tsx',
    ])
    for (const u of uses) expect(u.tag, `${u.file} mounts a mark that only copies`).toMatch(/\b(node|open)=/)
    // The one chip an id's copy lives in: a thread's id there is a link (`onOpen`), a task's keeps its copy.
    const mark = files.find((f) => f.file === 'web/src/components/org/ThreadIdMark.tsx')!.text
    expect(mark).toMatch(/onOpen=\{jump\}/)
    expect(mark).not.toMatch(/copyTextRobust/)
  })

  it('the mark renders nothing unless the switch is on, or its place shows only with it', () => {
    const mark = files.find((f) => f.file === 'web/src/components/org/ThreadIdMark.tsx')!.text
    expect(mark).toMatch(/useShowHiddenLines\(\)/)
    expect(mark).toMatch(/if \(!on && !always\) return null/)
    expect(mark).toMatch(/<CopyableId\b/)
  })
})
