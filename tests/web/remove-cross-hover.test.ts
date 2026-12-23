/**
 * A remove's cross answers the pointer one way (standard.md, "Other keys": a chip's, pill's or row's
 * remove draws `ICON_CROSS` at the size of its text): the hover grey (`--bg-hover`) under it where the
 * key has a fill, and the cross in `--fg`.
 *
 * 2026-12-23, the UI audit: of the 22 keys that hold only that cross, eight answered that way (a filter
 * chip's, a draft's source and workspace chips, a pinned heading's, a comment's). Four turned the cross
 * red (the composer's task pill, a dock chip's unpin, a picked topic member, a queued message), four
 * filled with `--bg-secondary` and one with `--bg-tertiary` (lighter than the grey chip they sit on),
 * and a task's dependency did not answer at all.
 *
 * The scan starts from the drawing: every `<button>` that holds only `ICON_CROSS`. Its class must have
 * a `:hover` rule of its own, and that rule's fill and words are the two above. A key with a reason for
 * another answer is listed with why; a listed key that answers the family's way fails, so the list only
 * shrinks.
 *
 * What it cannot see: a remove drawn with another icon, a key whose class is built by an expression,
 * and a hover written on a parent (`.row:hover .x`), which shows the key and is not its answer.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

/** A key that holds only the cross and answers the pointer its own way, and why. */
const OWN_ANSWER: Record<string, string> = {
  'chat-image-remove': 'over a picture: a dark disc with a white cross, shown with the picture\'s hover',
  'lightbox-close': 'on the image viewer\'s dark stage (panel-close-key-guard lists it too)',
  'tag-chip-remove': 'inside a tag, in the tag\'s own colour: the tag\'s tint under it',
  'mail-chip-x': 'takes its chip\'s colour, red on an address the server will refuse: it only goes from faint to full',
  'chat-queued-cancel': 'throws away a queued message with no confirm: the red words of a Discard (standard.md, "A plain key of words")',
}

const FILL = 'var(--bg-hover)'
const WORDS = 'var(--fg)'

/** The class of every `<button>` that holds only `ICON_CROSS`, with where it is drawn. */
function crossKeys(): Map<string, string> {
  const out = new Map<string, string>()
  for (const file of walk(WEB_SRC, ['.tsx']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    const src = blankComments(fs.readFileSync(file, 'utf8'))
    for (const m of src.matchAll(/>\s*\{ICON_CROSS\}\s*<\/button>/g)) {
      const from = src.lastIndexOf('<button', m.index)
      const tag = src.slice(from, m.index)
      const line = src.slice(0, from).split('\n').length
      const cls = /className=(?:"([^"]+)"|\{'([^']+)'\}|\{`([^`$]+)`\})/.exec(tag)
      const name = (cls?.[1] ?? cls?.[2] ?? cls?.[3] ?? '').trim().split(/\s+/)[0] ?? ''
      out.set(name || `(no plain class) ${rel}:${line}`, `${rel}:${line}`)
    }
  }
  return out
}

/** Every declaration under a selector that names `:hover`, read once. */
let hovers: { where: string; selectors: string[]; prop: string; value: string }[] | undefined
function hoverDecls() {
  hovers ??= walk(WEB_SRC, ['.css']).sort().flatMap((file) => {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    return scanCss(rel, fs.readFileSync(file, 'utf8'))
      .filter((d) => d.selectors.some((s) => s.includes(':hover')))
      .map((d) => ({ where: `${rel}:${d.line}`, selectors: d.selectors, prop: d.prop, value: d.value.replace(/\s*!important$/, '').trim() }))
  })
  return hovers
}

/** The declarations of every rule whose last compound is `.cls:hover`, in every stylesheet. */
function hoverRules(cls: string): { where: string; prop: string; value: string }[] {
  const own = new RegExp(`\\.${cls}(?![\\w-])[^\\s>+~]*:hover[^\\s>+~]*$`)
  return hoverDecls().filter((d) => d.selectors.some((s) => own.test(s.trim())))
}

describe('a remove\'s cross answers the pointer one way', () => {
  const keys = crossKeys()

  it('finds the keys that hold only the cross, each with a class of its own', () => {
    expect(keys.size).toBeGreaterThanOrEqual(20)
    expect([...keys.keys()].filter((k) => k.startsWith('(no plain class)'))).toEqual([])
  })

  it.each([...keys.keys()].filter((k) => !(k in OWN_ANSWER) && !k.startsWith('(no plain class)')))('%s: the hover grey under a cross in --fg', (cls) => {
    const rules = hoverRules(cls)
    const words = rules.filter((r) => r.prop === 'color')
    const fills = rules.filter((r) => r.prop === 'background' || r.prop === 'background-color')
    // It answers: the cross turns to the text colour.
    expect(words.map((r) => r.value), `${cls} (${keys.get(cls)}) has no :hover colour of its own`).not.toEqual([])
    expect(words.filter((r) => r.value !== WORDS).map((r) => `${r.where} color: ${r.value}`)).toEqual([])
    expect(fills.filter((r) => r.value !== FILL).map((r) => `${r.where} ${r.prop}: ${r.value}`)).toEqual([])
  })

  it.each(Object.keys(OWN_ANSWER))('%s is still drawn and still answers its own way', (cls) => {
    expect(keys.has(cls), `${cls} no longer holds only the cross: take it off the list`).toBe(true)
    const rules = hoverRules(cls)
    const family = rules.some((r) => r.prop === 'color' && r.value === WORDS) && !rules.some((r) => /^background/.test(r.prop) && r.value !== FILL)
    expect(family, `${cls} answers the family's way now: take it off the list`).toBe(false)
  })
})
