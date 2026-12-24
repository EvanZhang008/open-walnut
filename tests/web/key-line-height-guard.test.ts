/**
 * Keys on one line are one height (standard.md, "The button family": a dense text key is 24 px "as
 * the `.btn-icon.btn-sm` keys beside it, so the line keeps one height"; the close key is 28 px
 * "where the icon keys beside it in the same head are 28 px").
 *
 * 2026-12-13, a sweep of neighbouring controls on real data: under every chat message, the copy
 * keys MD and Rich were 28 px in a strip of 24 px icon keys (Pin, Read in a split, Rewind), so the
 * strip was 4 px taller than its icon keys and a hover drew fills of two heights. The source held
 * more: "Walnut added 2" in the same strip, the file picker's "Select folder" between two 24 px
 * icon keys, the browser replay's 24 px close beside its 28 px More, and a plugin's Preview beside
 * its 24 px star.
 *
 * The class, read from the TSX (key-line-scan.ts): the family keys that are children of one
 * element are one small size. A text key among 24 px icon keys carries `btn-dense`; an icon key
 * among 28 px keys carries no `btn-sm`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { join, relative } from 'node:path'
import { walk } from './css-scan'
import { DRAWS, keySize, mixedLines, sizedKeys } from './key-line-scan'

const ROOT = join(__dirname, '..', '..')
const FILES = ['web/src', 'plugin-store', 'examples/plugins']
  .flatMap((d) => walk(join(ROOT, d), ['.tsx']))
  .filter((f) => !/\.test\.|\.spec\./.test(f))
const rel = (f: string) => relative(ROOT, f)
const read = (p: string) => fs.readFileSync(join(ROOT, p), 'utf8')

/**
 * Lines that keep two sizes, each with why and what is still uneven. Keep it short; a new entry
 * needs the same kind of reason (its keys are not on one line, or the key is drawn at one size in
 * other places too). Each entry names one element: the file and the first class of the parent.
 */
const KEPT: Record<string, string> = {
  'web/src/components/sessions/QuotePinSelectionBar.tsx quote-pin-ask-group':
    'a split key: the caret is the second part of "Ask here", joined to it by a negative margin. The family has no split key, so the caret stays the small icon key: its hover fill is 24 px against the 28 px of "Ask here"',
  'web/src/components/org/RequestCard.tsx org-thread-box-end':
    'the same last row as a box\'s (below), for one Request',
  'web/src/components/org/thread-card-boxes.tsx org-thread-box-end':
    "a box's Acknowledge is the cards' one Acknowledge key, 28 px wherever a card draws it (a box's end, an entry's own line, its room while a reply is written); dense here alone would give the cards two Acknowledge sizes. The More beside it is a quiet 24 px key with no fill at rest",
}

const wrap = (keys: string) => `export const X = () => <div className="row">${keys}</div>`
const TEXT = '<button className="btn btn-sm">Show</button>'
const DENSE = '<button className="btn btn-sm btn-dense">Show</button>'
const ICON24 = '<button className="btn btn-icon btn-sm">{ICON_PIN}</button>'
const ICON28 = '<button className="btn btn-icon">{ICON_PIN}</button>'

describe('keys on one line are one height', () => {
  it('reads a key size from its classes', () => {
    expect(keySize('btn btn-icon btn-sm btn-ghost')).toBe('icon24')
    expect(keySize('btn btn-icon')).toBe('icon28')
    expect(keySize('btn btn-sm btn-ghost')).toBe('text28')
    expect(keySize('btn btn-ghost btn-sm btn-dense')).toBe('text24')
    // The default key, a link, a row and a count key are not small keys of a line.
    for (const cls of ['btn btn-primary', 'btn btn-link btn-sm', 'btn btn-block btn-sm', 'btn btn-round', 'chip-btn btn-small']) {
      expect(keySize(cls), cls).toBeUndefined()
    }
  })

  it('finds a line of two sizes, and passes a line of one', () => {
    expect(mixedLines(wrap(ICON24 + TEXT))).toHaveLength(1)
    expect(mixedLines(wrap(ICON24 + ICON28))).toHaveLength(1)
    expect(mixedLines(wrap(DENSE + TEXT))).toHaveLength(1)
    expect(mixedLines(wrap(DENSE + ICON28))).toHaveLength(1)
    expect(mixedLines(wrap(ICON24 + DENSE))).toEqual([])
    expect(mixedLines(wrap(ICON28 + TEXT))).toEqual([])
    // Either side of `||`, a chained map, and a return inside a map body's `if`.
    expect(mixedLines(wrap(`${ICON24}{custom || ${TEXT}}`))).toHaveLength(1)
    expect(mixedLines(wrap(`{list.map((x) => ${ICON24}).filter(Boolean)}${TEXT}`))).toHaveLength(1)
    expect(mixedLines(wrap(`{list.map((x) => { if (x.on) return ${ICON24}; return null })}${TEXT}`))).toHaveLength(1)
    // A function inside a map body is not the map's own return.
    expect(mixedLines(wrap(`{list.map((x) => { const f = () => { return ${ICON24} }; return null })}${TEXT}`))).toEqual([])
    // Through a condition, a fragment and a map; a shared key by what it draws.
    expect(mixedLines(wrap(`${ICON24}{on && ${TEXT}}`))).toHaveLength(1)
    expect(mixedLines(wrap(`${ICON24}{on ? <>${TEXT}</> : null}`))).toHaveLength(1)
    expect(mixedLines(wrap(`{list.map((x) => ${ICON24})}${TEXT}`))).toHaveLength(1)
    expect(mixedLines(wrap(`<FitButton icon={x} label="Larger" />${ICON24}`))).toHaveLength(1)
    expect(mixedLines(wrap(`<FitButton icon={x} label="Larger" iconOnly /><HeaderFitMore />${TEXT}`))).toEqual([])
    expect(mixedLines(wrap(`<FitButton icon={x} label="Larger" iconOnly={false} />${ICON24}`))).toHaveLength(1)
    // The shared Copy key: small by default, an icon key by its kind, dense by its class.
    expect(mixedLines(wrap(`${ICON24}<CopyButton text={t} />`))).toHaveLength(1)
    expect(mixedLines(wrap(`${ICON24}<CopyButton text={t} className="btn-dense" />`))).toEqual([])
    expect(mixedLines(wrap(`${ICON24}<CopyButton text={t} kind="icon" />`))).toEqual([])
    expect(mixedLines(wrap(`${ICON28}<CopyButton text={t} kind="icon" />`))).toHaveLength(1)
    expect(mixedLines(wrap(`${ICON24}<CopyButton text={t} kind="icon" small={false} />`))).toHaveLength(1)
    expect(mixedLines(wrap(`${ICON24}<CopyButton text={t} small={false} /><CopyButton text={t} kind="link" />`))).toEqual([])
    expect(mixedLines(wrap(`${ICON24}<CopyMessageButtons markdown={t} />`))).toEqual([])
    // A class the scan cannot read as plain words is left alone, and so is the notice's own cross.
    expect(mixedLines(wrap(`${ICON24}<button className={dense ? 'btn btn-sm btn-dense' : 'btn btn-sm'}>Zoom</button>`))).toEqual([])
    expect(mixedLines(wrap(`${TEXT}<NoticeClose onClose={close} />`))).toEqual([])
    // A state class in a template does not hide the size.
    expect(mixedLines(wrap(`${ICON24}<button className={\`btn btn-sm\${on ? ' is-on' : ''}\`}>Show</button>`))).toHaveLength(1)
    // Keys of different parents are not one line.
    expect(mixedLines(`export const X = () => <div><span>${ICON24}</span><span>${TEXT}</span></div>`)).toEqual([])
  })

  it('the shared keys draw the sizes the scan says', () => {
    const fit = read('web/src/components/common/HeaderFit.tsx')
    expect(fit).toContain("className={`btn ${iconOnly ? 'btn-icon' : 'btn-sm btn-ghost'} ${className}`.trim()}")
    expect(/className="btn btn-icon"\s+data-fit-more=""/.test(fit)).toBe(true)
    expect(read('web/src/components/org/thread-card-box-menu.tsx')).toContain('className="btn btn-sm btn-ghost btn-icon org-thread-box-more"')
    // The Copy key is small unless told otherwise, and its caller's classes follow the family's.
    const copy = read('web/src/components/common/CopyButton.tsx')
    expect(copy).toContain("kind = 'default', small = true,")
    expect(copy).toContain("className={`btn${small ? ' btn-sm' : ''}${KIND_CLASS[kind]}")
    // A message's two copy keys are dense: they stand in the strip of 24 px icon keys.
    const both = read('web/src/components/common/CopyMessageButtons.tsx')
    expect(both.match(/<CopyButton /g)).toHaveLength(2)
    expect(both.match(/<CopyButton [^>]*kind="ghost"[^>]*\n\s+className="msg-copy-btn btn-dense"/g)).toHaveLength(2)
    expect(Object.keys(DRAWS).sort()).toEqual(['CardBoxMenu', 'CopyButton', 'CopyMessageButtons', 'FitButton', 'HeaderFitMore'])
  })

  it('no line of the app holds keys of two small sizes', () => {
    let keys = 0
    const found: string[] = []
    const keptSeen = new Map<string, number>()
    for (const f of FILES) {
      const text = fs.readFileSync(f, 'utf8')
      keys += sizedKeys(text, f)
      for (const m of mixedLines(text, f)) {
        const id = `${rel(f)} ${m.parent}`
        if (KEPT[id]) { keptSeen.set(id, (keptSeen.get(id) ?? 0) + 1); continue }
        found.push(`${rel(f)}:${m.line} <${m.parent}> ${m.keys.join(', ')}: ${m.why}`)
      }
    }
    // The scan reads the tree: the app draws hundreds of small keys.
    expect(keys).toBeGreaterThan(300)
    expect(found, 'keys that share a line share a height (standard.md, "The button family"); a parent that stacks its keys goes in KEPT with why').toEqual([])
    // A kept entry covers the one element it was written for: gone, it leaves KEPT; a second element
    // of the same name in the file is a new line to fix or to name.
    expect(Object.keys(KEPT).map((k) => `${k}: ${keptSeen.get(k) ?? 0}`), 'each kept line is found exactly once').toEqual(Object.keys(KEPT).map((k) => `${k}: 1`))
  })
})
