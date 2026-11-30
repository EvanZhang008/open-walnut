/**
 * Two classes, enumerated from web/src (2026-11-29: the user keeps the developer switch on and asked
 * for the hidden card lines rendered as threads he can click, and for each thread's id on its card):
 *  1. A reader of a reply's hidden text never shows a card line raw again: the fold's block
 *     (`chat-hidden-lines`) is drawn by hidden-card-lines.tsx alone, and every file that computes
 *     hidden lines (hiddenLinesOf) hands them to the fold, whose body is HiddenCardLines.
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

describe('a reply\'s hidden text renders its card lines as thread rows', () => {
  it('only hidden-card-lines.tsx draws the fold\'s block', () => {
    const drawers = files.filter((f) => /className=["{`][^>]*\bchat-hidden-lines\b/.test(f.text)).map((f) => f.file)
    expect(drawers).toEqual([ROWS])
  })

  it('every file that computes hidden lines hands them to the fold, and the fold mounts the rows', () => {
    const readers = files.filter((f) => /\bhiddenLinesOf\(|\bmessage\.hidden\b/.test(f.text) && !f.file.startsWith('web/src/utils/'))
    expect(readers.length).toBeGreaterThan(0)
    for (const r of readers) expect(r.text, `${r.file} renders HiddenLinesFold`).toMatch(/<HiddenLinesFold\b/)
    const msg = files.find((f) => f.file === 'web/src/components/sessions/SessionMessage.tsx')!.text
    const fold = msg.slice(msg.indexOf('export function HiddenLinesFold('))
    const body = fold.slice(0, fold.indexOf('\n}\n'))
    expect(body).toMatch(/<HiddenCardLines text=\{text\} \/>/)
    expect(body).not.toMatch(/>\{text\}</)
    // His message he only typed says where Walnut filed it, with the same switch (FiledThreadLine).
    expect(msg).toMatch(/<FiledThreadLine hints=\{message\.hints\} \/>/)
  })

  it('the rows use the shared parser and the thread line\'s own link', () => {
    const model = files.find((f) => f.file === 'web/src/components/sessions/hidden-card-lines-model.ts')!.text
    expect(model).toMatch(/from '@open-walnut\/card-tag'/)
    expect(model).not.toMatch(/walnut-card/)
    const rows = files.find((f) => f.file === ROWS)!.text
    expect(rows).toMatch(/<ThreadOpenLink\b/)
    expect(rows).toMatch(/<ThreadIdMark\b/)
    expect(rows).not.toMatch(/<svg\b|askThreadFocus|useOpenThread/)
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
    expect(head.slice(0, head.indexOf('</button>'))).not.toMatch(/ThreadIdMark/)
  })

  it('the mark renders nothing unless the switch is on, or its place shows only with it', () => {
    const mark = files.find((f) => f.file === 'web/src/components/org/ThreadIdMark.tsx')!.text
    expect(mark).toMatch(/useShowHiddenLines\(\)/)
    expect(mark).toMatch(/if \(!on && !always\) return null/)
    expect(mark).toMatch(/<CopyableId\b/)
  })
})
