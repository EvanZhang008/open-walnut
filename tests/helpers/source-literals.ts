/**
 * The literals of TypeScript or JavaScript source text, read the way the language reads them.
 *
 * A raw quote scanner (`[...block.matchAll(/'([^']+)'/g)]`) skips no comment: an apostrophe in
 * prose ("a service set's processes") pairs with the next quote, and the check reads prose as data
 * (2026-09-01, 2026-11-25, 2026-11-29: 342 made-up file paths). This walker reads the text once:
 * `//` and block comments are skipped, a double-quoted or template string starts nothing inside it
 * (a template's `${...}` is read as code), a `\'` ends nothing, and a regular expression is one
 * token. tests/unit/quoted-literal-scanner-guard.test.ts keeps every test on it.
 */

export type Quote = "'" | '"' | '`' | '/'

export interface Literal {
  quote: Quote
  /** The text between the delimiters as written: escapes kept, a template's `${...}` kept. */
  body: string
  /** A string's value, escapes decoded; a template's or a pattern's body as it is. */
  value: string
  /** A template's text around its `${...}`, as written (the text a reader of it sees). */
  parts?: string[]
  /** A pattern's flags. */
  flags?: string
  /** Where the literal starts (its opening delimiter) and ends (just past its closing one). */
  start: number
  end: number
}

/** A `/` here starts a regular expression, not a division (judged by what comes before it). */
function regexAt(src: string, i: number): boolean {
  let k = i - 1
  while (k >= 0 && /\s/.test(src[k]!)) k--
  if (k < 0) return true
  if (/[(,=:[!&|?{};+\-*%>~^]/.test(src[k]!)) return true
  return /\b(?:return|typeof|case|in|of|void|delete|throw|yield|await)$/.test(src.slice(Math.max(0, k - 7), k + 1))
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }

/** A quoted string's value: its escapes decoded as the language decodes them. */
function cooked(body: string): string {
  return body.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g,
    (_, cp?: string, u?: string, x?: string, c?: string) => {
      if (cp ?? u ?? x) { const n = parseInt((cp ?? u ?? x)!, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : _ }
      if (c === '\n' || c === '\r\n' || c === '\r') return ''
      return ESCAPES[c!] ?? c!
    })
}

/** A single- or double-quoted string at `i`: the index past it (at the newline when it never closes). */
function quoted(src: string, i: number, out: Literal[] | null): number {
  const q = src[i] as "'" | '"'
  let j = i + 1
  while (j < src.length && src[j] !== q && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
  if (src[j] !== q) return Math.min(j, src.length)
  const body = src.slice(i + 1, j)
  out?.push({ quote: q, body, value: cooked(body), start: i, end: j + 1 })
  return j + 1
}

/** A template at `i`: the index past it. Its `${...}` is code, so the literals in it are read too. */
function template(src: string, i: number, out: Literal[] | null): number {
  const parts: string[] = []
  let from = i + 1
  let j = i + 1
  while (j < src.length && src[j] !== '`') {
    if (src[j] === '\\') j += 2
    else if (src[j] === '$' && src[j + 1] === '{') { parts.push(src.slice(from, j)); j = code(src, j + 2, out, true); from = j }
    else j++
  }
  const end = Math.min(j + 1, src.length)
  const body = src.slice(i + 1, Math.min(j, src.length))
  parts.push(src.slice(from, Math.min(j, src.length)))
  out?.push({ quote: '`', body, value: body, parts, start: i, end })
  return end
}

const FLAGS = /[a-z]*/y

/** A regular expression at `i`: the index past its flags, or -1 when the line never closes it. */
function pattern(src: string, i: number, out: Literal[] | null): number {
  let j = i + 1
  let inClass = false
  while (j < src.length && src[j] !== '\n') {
    const d = src[j]!
    if (d === '\\') { if (src[j + 1] === '\n') break; j += 2; continue }
    if (inClass) { if (d === ']') inClass = false }
    else if (d === '[') inClass = true
    else if (d === '/') break
    j++
  }
  if (src[j] !== '/') return -1
  // Sticky at the closing slash: a copy of the rest of the text per pattern made the walk quadratic.
  FLAGS.lastIndex = j + 1
  const flags = FLAGS.exec(src)![0]
  const body = src.slice(i + 1, j)
  out?.push({ quote: '/', body, value: body, flags, start: i, end: j + 1 + flags.length })
  return j + 1 + flags.length
}

/** Code from `i`; with `interpolation`, up to and past the `}` that closes a template's `${`. */
function code(src: string, i: number, out: Literal[] | null, interpolation: boolean): number {
  let depth = 0
  while (i < src.length) {
    const c = src[i]!
    const n = src[i + 1]
    if (c === '/' && n === '/') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue }
    const end = literalAt(src, i, out)
    if (end > 0) { i = end; continue }
    if (interpolation) {
      if (c === '{') depth++
      else if (c === '}' && depth-- === 0) return i + 1
    }
    i++
  }
  return i
}

function literalAt(src: string, i: number, out: Literal[] | null): number {
  const c = src[i]
  if (c === "'" || c === '"') return quoted(src, i, out)
  if (c === '`') return template(src, i, out)
  if (c === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && regexAt(src, i)) return pattern(src, i, out)
  return -1
}

/** The end (exclusive) of the string, template or regular expression starting at `i`, or -1 when none starts there. */
export function literalEnd(src: string, i: number): number {
  return literalAt(src, i, null)
}

/** Every literal of `text` (strings, templates, patterns), in the order they start; comments skipped. */
export function sourceLiterals(text: string): Literal[] {
  const out: Literal[] = []
  code(text, 0, out, false)
  return out.sort((a, b) => a.start - b.start)
}

/**
 * The single-quoted strings of `text`, in order, as their values: what `/'([^']*)'/g` was meant to
 * read. With `match`, only the values it matches.
 */
export function quotedStrings(text: string, match?: RegExp): string[] {
  const keep = match && new RegExp(match.source, match.flags.replace(/[gy]/g, ''))
  return sourceLiterals(text).filter((l) => l.quote === "'" && (!keep || keep.test(l.value))).map((l) => l.value)
}

/**
 * Comments become spaces, so every index still points at the same place; strings and patterns stay.
 * Linear: the text between comments goes out in runs, never a character at a time.
 */
export function blankComments(src: string): string {
  const out: string[] = []
  let from = 0
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    const n = src[i + 1]
    if (c === '/' && (n === '/' || n === '*')) {
      const e = n === '/' ? src.indexOf('\n', i) : src.indexOf('*/', i + 2)
      const stop = e < 0 ? src.length : n === '/' ? e : e + 2
      out.push(src.slice(from, i), src.slice(i, stop).replace(/[^\n]/g, ' '))
      i = from = stop
      continue
    }
    const end = literalEnd(src, i)
    i = end > 0 ? end : i + 1
  }
  out.push(src.slice(from))
  return out.join('')
}

/**
 * The literals of `src` (those `which` picks; all by default) become spaces of the same length, so
 * every index still points at the same place. A literal inside one already blanked (a string in a
 * template's `${...}`) goes with it. One pass: rebuilding the whole text once per literal was
 * quadratic, and a guard walking web/src that way took 3 s of its 15 (2026-12-20,
 * live-text-partial-lines-guard.test.ts timed out under load). tests/unit/quoted-literal-scanner-guard.test.ts
 * keeps every test on this one.
 */
export function blankLiterals(src: string, which: (l: Literal) => boolean = () => true): string {
  return blankSpans(src, sourceLiterals(src).filter(which))
}

/**
 * `spans` of `src` (each `{ start, end }`, in the order they start) become spaces of the same length,
 * in one pass; a span inside one already blanked goes with it.
 */
export function blankSpans(src: string, spans: ReadonlyArray<{ start: number; end: number }>): string {
  const out: string[] = []
  let at = 0
  for (const s of spans) {
    if (s.start < at) continue
    out.push(src.slice(at, s.start), ' '.repeat(s.end - s.start))
    at = s.end
  }
  out.push(src.slice(at))
  return out.join('')
}

/** Code alone: comments and literals both become spaces (indexes kept). */
export function blankCommentsAndLiterals(src: string): string {
  return blankLiterals(blankComments(src))
}
