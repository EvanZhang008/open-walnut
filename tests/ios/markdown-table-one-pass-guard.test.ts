/**
 * A markdown table the phone draws outside the chat timeline (letters, thread cards, sheets)
 * lays itself out in one pass, and never measures its cells on the main thread.
 *
 * 2026-12-16: the iPhone froze 26 s on a session page with thread cards, then the watchdog
 * killed it. Its main thread was in `MarkdownTableView.relayout()`, run from an
 * `onGeometryChange` action: the table kept its column widths in `@State`, drew every cell on
 * one unwrapped line first, measured them all with TextKit on the main thread, then drew again
 * at another size. Under a parent that reacts to sizes (the held, lazily drawn thread feed;
 * 2026-11-04 a height-measured fold), each new size started another layout and more tables.
 *
 * Now `MarkdownTableView` draws through `MarkdownTableGrid`, a `Layout` whose size is a pure function of the width offered and
 * its cells. This fails when:
 *  - any view in ios-native/Walnut/Markdown feeds its own geometry back into itself
 *    (`onGeometryChange`, `GeometryReader`, `onPreferenceChange`), but the one reader laid OVER the
 *    never-drawn table that takes the height: what is inside an overlay changes no size;
 *  - the table asks the scroll it is in for its width (`containerRelativeFrame`): a scroll knows it only
 *    once placed, so the height was measured for one width and the rows drawn for another (2026-12-28);
 *  - `MarkdownTableView` keeps state again;
 *  - a TextKit measurement of table cells (`MarkdownTableLayout.measure`, `naturalWidth`,
 *    `longestWordWidth`) is called from anywhere but the timeline's layout, which runs on the
 *    `TimelineLayoutActor`, off the main thread.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '../../ios-native')
const appDirs = ['Walnut', 'WalnutShare', 'WalnutWidgets', 'WalnutAutoFill', 'Shared']

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of names) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...swiftFiles(p))
    else if (name.endsWith('.swift')) out.push(p)
  }
  return out
}

/** Source with comments removed, so a sentence about a call never counts as one. */
function code(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

const rel = (p: string) => relative(root, p)

describe('markdown tables lay out in one pass, off the main thread', () => {
  it('no markdown view feeds its own geometry back into itself', () => {
    const files = swiftFiles(join(root, 'Walnut/Markdown'))
    expect(files.length).toBeGreaterThan(3)
    const over = /\.hidden\(\)\.overlay \{\s*GeometryReader \{/
    expect(code(join(root, 'Walnut/Markdown/MarkdownTableView.swift'))).toMatch(over)
    const offenders = files.flatMap((f) =>
      /\b(onGeometryChange|GeometryReader|onPreferenceChange|containerRelativeFrame)\b/.test(code(f).replace(over, '')) ? [rel(f)] : [],
    )
    expect(offenders, 'a size read back into state makes a second layout').toEqual([])
  })

  it('MarkdownTableView keeps no state', () => {
    const src = code(join(root, 'Walnut/Markdown/MarkdownTableView.swift'))
    const body = src.slice(src.indexOf('struct MarkdownTableView'), src.indexOf('enum MarkdownTablePart'))
    expect(body.length).toBeGreaterThan(100)
    expect(body).not.toMatch(/@State\b/)
    expect(src).toMatch(/struct MarkdownTableGrid:\s*Layout/)
  })

  it('cells are measured with TextKit only by the timeline layout, off the main thread', () => {
    // Only the timeline's layout calls them; MarkdownTableLayout itself calls them unprefixed.
    const allowed = new Set(['Walnut/Timeline/TimelineTable.swift'])
    const callers = appDirs
      .flatMap((d) => swiftFiles(join(root, d)))
      .filter((f) => /MarkdownTableLayout\.(measure|naturalWidth|longestWordWidth)\s*\(/.test(code(f)))
      .map(rel)
    expect(callers.filter((f) => !allowed.has(f))).toEqual([])
    // The timeline's tables are laid out by its row builder, which only the layout actor owns.
    const app = appDirs.flatMap((d) => swiftFiles(join(root, d)))
    const layouts = app.filter((f) => /TimelineTable\.layout\s*\(/.test(code(f))).map(rel)
    expect(layouts).toEqual(['Walnut/Timeline/TimelineRowBuilder.swift'])
    const builders = app.filter((f) => /TimelineRowBuilder\s*\(/.test(code(f))).map(rel)
    expect(builders).toEqual(['Walnut/Timeline/TimelineLayoutActor.swift'])
    expect(code(join(root, 'Walnut/Timeline/TimelineLayoutActor.swift'))).toMatch(/\bactor\s+TimelineLayoutActor\b/)
  })
})
