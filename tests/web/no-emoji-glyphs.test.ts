/**
 * No color emoji where an icon is meant (spec 4.2, C73). iOS draws a play
 * triangle, a question ornament, a warning sign, pause and the curved arrow
 * as color emoji unless the character is followed by U+FE0E (text
 * presentation), so the phone's buttons and status marks turned into
 * stickers. Icons come from components/common/Icons.tsx or PhoneIcons.tsx.
 *
 * Scans web/src: the JSX text and string literals of every .ts and .tsx file
 * and every stylesheet (a `content` can type a glyph too), comments skipped,
 * as the characters they render: literal, escaped (`\u{1F4C4}`, `\1F4C4` in
 * CSS) or a numeric entity (`&#128274;`). A character followed by U+FE0F
 * (emoji presentation) counts too: it asks for the sticker by name.
 * No file may hold one. There is no baseline: it held 22 files until each
 * got its icon, and three of its numbers had gone stale and would have let
 * new emoji in.
 */
import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { decodeEntities, decodeEscapes, stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')
const WEB_SRC = join(ROOT, 'web', 'src')
const TEXT_PRESENTATION = '\uFE0E'
const EMOJI_PRESENTATION = '\uFE0F'

/** The spec's list, drawn as emoji by iOS even though their default is text. */
const IOS_EMOJI_GLYPHS = [0x25b6, 0x2753, 0x26a0, 0x23f8, 0x2934]
/** Emoji_Presentation=Yes code points that show up in UI code. */
const EMOJI_PRESENTATION_RANGES: [number, number][] = [
  [0x231a, 0x231b], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x26a1, 0x26a1], [0x26aa, 0x26ab],
  [0x26d4, 0x26d4], [0x2705, 0x2705], [0x270a, 0x270b], [0x2728, 0x2728],
  [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757],
  [0x2795, 0x2797], [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x1f300, 0x1faff],
]

export function isEmojiProne(cp: number): boolean {
  if (IOS_EMOJI_GLYPHS.includes(cp)) return true
  return EMOJI_PRESENTATION_RANGES.some(([a, b]) => cp >= a && cp <= b)
}

const isSelector = (ch: string) => ch === TEXT_PRESENTATION || ch === EMOJI_PRESENTATION

/** A stylesheet's comments blanked out, line numbers kept. */
const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
/** `\1F512` in a stylesheet is the character it draws. */
const decodeCssEscapes = (css: string) =>
  css.replace(/\\([0-9a-fA-F]{1,6})[ \t]?/g, (m, h: string) => {
    const cp = parseInt(h, 16)
    return cp > 0x1f && cp <= 0x10ffff ? String.fromCodePoint(cp) : m
  })

/**
 * Emoji-prone characters not followed by U+FE0E, and any other character
 * followed by U+FE0F, with their line numbers.
 */
export function findEmojiGlyphs(src: string, kind: 'code' | 'css' = 'code'): { line: number; cp: number }[] {
  const text = kind === 'css' ? decodeCssEscapes(stripCssComments(src)) : decodeEntities(decodeEscapes(stripComments(src)))
  const hits: { line: number; cp: number }[] = []
  let line = 1
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '\n') { line += 1; continue }
    const cp = ch.codePointAt(0) ?? 0
    if (cp < 0x2000) continue
    const next = chars[i + 1]
    if (isEmojiProne(cp) ? next !== TEXT_PRESENTATION : next === EMOJI_PRESENTATION && !isSelector(ch)) hits.push({ line, cp })
  }
  return hits
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if ((/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) || name.endsWith('.css')) out.push(p)
  }
  return out
}

const fmt = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`

/** Every emoji-prone glyph under `dir`, as `file:line U+XXXX` (paths relative to `dir`). */
export function emojiGlyphsUnder(dir: string): string[] {
  const out: string[] = []
  for (const f of sourceFiles(dir)) {
    const rel = relative(dir, f).split('\\').join('/')
    for (const h of findEmojiGlyphs(readFileSync(f, 'utf8'), f.endsWith('.css') ? 'css' : 'code')) out.push(`${rel}:${h.line} ${fmt(h.cp)}`)
  }
  return out.sort()
}

describe('no color emoji glyphs in UI code', () => {
  it('finds glyphs in text and strings, not in comments, and honors U+FE0E', () => {
    const src = [
      '// \u25B6 a comment',
      '/* \u26A0 block */',
      "const a = '\u25B6'",
      "const b = '\u25B6\uFE0E'",
      '<span>\u2753</span>',
      "const url = 'https://x.test/a' // \u23F8 trailing",
    ].join('\n')
    expect(findEmojiGlyphs(src)).toEqual([{ line: 3, cp: 0x25b6 }, { line: 5, cp: 0x2753 }])
  })

  it('counts escaped glyphs in source as the characters they render', () => {
    const src = [
      String.raw`const open = '\u25B6'`,
      String.raw`const ok = '\u25B6\uFE0E'`,
      String.raw`const wrench = '\u{1F527}'`,
    ].join('\n')
    expect(findEmojiGlyphs(src)).toEqual([{ line: 1, cp: 0x25b6 }, { line: 3, cp: 0x1f527 }])
  })

  it('counts a glyph written as a numeric entity, and a character that asks for its emoji form', () => {
    const src = [
      '<span>&#128274;</span>',
      '<span>&#x1F4C4;</span>',
      '<div>&#x26A0;&#xFE0F;</div>',
      String.raw`const heart = '\u2764\uFE0F'`,
      String.raw`const box = '\u2611\uFE0F'`,
      String.raw`const text = '\u26A0\uFE0E'`,
      String.raw`const run = /[\uFE0E\uFE0F]+/g`,
      '<span>&amp; &#39;plain&#39; &#8594;</span>',
    ].join('\n')
    expect(findEmojiGlyphs(src)).toEqual([
      { line: 1, cp: 0x1f512 }, { line: 2, cp: 0x1f4c4 }, { line: 3, cp: 0x26a0 },
      { line: 4, cp: 0x2764 }, { line: 5, cp: 0x2611 },
    ])
  })

  it('reads .ts, .tsx and stylesheets, at any depth, and leaves type declarations alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'emoji-glyphs-'))
    try {
      mkdirSync(join(dir, 'deep', 'er'), { recursive: true })
      writeFileSync(join(dir, 'labels.ts'), "export const LABEL = '\u2B50 Quick access'\n")
      writeFileSync(join(dir, 'deep', 'Card.tsx'), 'export const Card = () => <span>&#128274;</span>\n')
      writeFileSync(join(dir, 'deep', 'er', 'card.css'), [
        '/* \u{1F4C1} in a comment */',
        String.raw`.a::before { content: '\1F4C1'; }`,
        ".b::before { content: '\u26A0\uFE0E'; }",
        String.raw`.c::after { content: '\2713'; }`,
      ].join('\n'))
      writeFileSync(join(dir, 'deep', 'types.d.ts'), "declare const x: '\u{1F512}'\n")
      writeFileSync(join(dir, 'notes.md'), '\u{1F512}\n')
      expect(emojiGlyphsUnder(dir)).toEqual(['deep/Card.tsx:1 U+1F512', 'deep/er/card.css:2 U+1F4C1', 'labels.ts:1 U+2B50'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('no file of web/src types an emoji-prone glyph', () => {
    expect(emojiGlyphsUnder(WEB_SRC)).toEqual([])
  })
})
