/**
 * What a source file renders, for the glyph guards (no-emoji-glyphs.test.ts,
 * disclosure-mark-guard.test.ts): comments blanked out and escapes decoded, line
 * numbers kept.
 */

/** Blank out comments, keep line numbers. Line comments only after space/start. */
export function stripComments(src: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  return src
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[\s;{}(),])\/\/[^\n]*/g, (m, lead: string) => lead + blank(m.slice(lead.length)))
}

/**
 * Decode `\uXXXX` and `\u{X...}` escapes into the characters they render, so
 * `'\u25B6'` in source counts like a literal one (C73: the ratchet used to
 * read only literal characters and missed every escaped play triangle).
 * Escapes hold no newline, so line numbers stay put.
 */
export function decodeEscapes(src: string): string {
  return src
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
}

/**
 * Decode numeric character references (`&#128274;`, `&#x1F4C4;`) into the characters they render:
 * JSX text draws them, so a lock or a page written as an entity is the same typed emoji as a
 * literal one (the emoji ratchet read only literals and escapes and missed every one of them).
 */
export function decodeEntities(src: string): string {
  const char = (cp: number, raw: string) => (cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : raw)
  return src
    .replace(/&#[xX]([0-9a-fA-F]{1,6});/g, (m, h: string) => char(parseInt(h, 16), m))
    .replace(/&#([0-9]{1,7});/g, (m, d: string) => char(parseInt(d, 10), m))
}
