/**
 * Which rules of a style sheet a browser must try on EVERY element it styles.
 *
 * Blink and WebKit file each style rule under one key read from the selector's subject (its
 * rightmost compound): an id, a class, an attribute name, a tag, or one of a few pseudo-classes
 * (`:link`, `:focus`, `:root`, `:host`, ...). An element is only tried against the rules filed
 * under its own id, classes, attributes and tag. A rule whose subject names none of those
 * (`.box > *`, `.box :is(span, br)`, `.box ::selection`, `:where(:has(> .x))`) is filed under
 * "universal" and tried on every element of the page, for every style it computes: a first style
 * of N new elements costs N times the universal rules.
 *
 * This module does two things with that:
 *  - it reads a sheet's style rules and says, for each complex selector, where an engine files it:
 *    `ownBucket` by the subject's own simple selectors alone (every engine; WebKit before
 *    311212@main of 2026-04 reads nothing else), `blinkBucket` as Blink does, which also looks
 *    inside an `:is()` or `:where()` that has ONE argument (WebKit too from that commit on). No
 *    dependency: a small reader, which throws on what it does not know (a nested rule) instead of
 *    guessing;
 *  - it rewrites the one universal form that can be given a key without knowing the page: a
 *    subject that is a LIST, `X :is(.a, .b)` or `X :where(.a, .b)`, becomes one selector per
 *    argument (`keySubject`), each matching the same elements with the same specificity. The
 *    build applies it to the app's own style sheets, the ones under web/src (`keyedSubjects`, a
 *    PostCSS plugin in vite.config.ts), so the sources keep their lists. A package's sheet and
 *    index.html's inline <style> are left as written.
 *    The rewrite acts only on a selector it read whole (`readsWhole`): one with an escape, a
 *    namespace bar, a functional pseudo-class it does not know, or anything a strict second reader
 *    does not write back as it stood, comes back as written.
 */

export interface SheetSelector {
  /** One complex selector of a rule's list, whitespace collapsed. */
  selector: string
  /** The rule's whole selector list, whitespace collapsed (to find it in the source). */
  rule: string
  /** The conditional at-rules around the rule, outermost first (`@media (max-width: 640px)`). */
  at: string[]
}

export type Bucket = 'id' | 'class' | 'attr' | 'tag' | 'pseudo' | 'universal'

export interface SubjectKey {
  /** The rightmost compound, as written. */
  subject: string
  /** A key written in the subject itself: an id, a class, an attribute or a tag (every engine files on it). */
  keyed: boolean
  /** Where an engine files the rule when it reads the subject's own simple selectors only. */
  ownBucket: Bucket
  /** Where Blink files the rule (rule_set.cc FindBestRuleSetAndAdd): it also looks inside a one-argument `:is()` or `:where()`. */
  blinkBucket: Bucket
  /** What the subject is made of when it has no key: why it is universal. */
  shape: string
  /** The subject's tag when a tag is its only key: every element of that tag is tried against the rule. */
  tagOnly?: string
}

const GROUP_AT_RULES = new Set(['media', 'supports', 'layer', 'container', 'starting-style', 'document', '-moz-document'])

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The index just past the string that opens at `i` (a quote), honouring escapes. */
function skipString(css: string, i: number): number {
  const quote = css[i]
  for (let j = i + 1; j < css.length; j++) {
    if (css[j] === '\\') { j++; continue }
    if (css[j] === quote) return j + 1
  }
  return css.length
}

/** The index of the `}` that closes the block opened just before `i`. */
function blockEnd(css: string, i: number): number {
  let depth = 1
  for (let j = i; j < css.length; j++) {
    const c = css[j]
    if (c === '"' || c === "'") { j = skipString(css, j) - 1; continue }
    if (c === '\\') { j++; continue }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return j
  }
  return css.length
}

/** Every complex selector of every style rule of `css`, in order. Comments are dropped first. */
export function sheetSelectors(css: string): SheetSelector[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: SheetSelector[] = []
  const walk = (from: number, to: number, at: string[]): void => {
    let i = from
    while (i < to) {
      // One rule: its prelude runs to a `{` or a `;` outside strings, parentheses and brackets.
      let j = i
      let depth = 0
      for (; j < to; j++) {
        const c = text[j]!
        if (c === '"' || c === "'") { j = skipString(text, j) - 1; continue }
        if (c === '\\') { j++; continue }
        if (c === '(' || c === '[') depth++
        else if (c === ')' || c === ']') depth--
        else if (depth === 0 && (c === '{' || c === ';')) break
      }
      const prelude = collapse(text.slice(i, j))
      if (j >= to) break
      if (text[j] === ';') { i = j + 1; continue }
      const end = Math.min(blockEnd(text, j + 1), to)
      if (prelude.startsWith('@')) {
        const name = /^@([\w-]+)/.exec(prelude)?.[1]?.toLowerCase() ?? ''
        // A rule inside @scope stands under the scope's root: read as written it would pass for a bare `*` or `::selection`.
        if (name === 'scope') throw new Error(`css-subject-keys: "${prelude.slice(0, 80)}": teach sheetSelectors to read a rule inside @scope as standing under its root before reading this sheet (a package's sheet in the build is read too)`)
        if (GROUP_AT_RULES.has(name)) walk(j + 1, end, [...at, prelude])
      } else if (prelude) {
        const body = text.slice(j + 1, end)
        if (/\{/.test(body.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ''))) {
          throw new Error(`css-subject-keys: a rule nested in "${prelude.slice(0, 80)}": teach sheetSelectors about nesting before reading this sheet (a package's sheet in the build is read too)`)
        }
        for (const selector of splitTop(prelude, ',')) out.push({ selector, rule: prelude, at })
      }
      i = end + 1
    }
  }
  walk(0, text.length, [])
  return out
}

/** `s` cut at each `sep` that is outside strings, parentheses and brackets; parts trimmed, empties dropped. */
export function splitTop(s: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let j = 0; j < s.length; j++) {
    const c = s[j]!
    if (c === '"' || c === "'") { j = skipString(s, j) - 1; continue }
    if (c === '\\') { j++; continue }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && c === sep) { parts.push(s.slice(start, j)); start = j + 1 }
  }
  parts.push(s.slice(start))
  return parts.map((p) => p.trim()).filter(Boolean)
}

/** The rightmost compound of a complex selector: what follows its last combinator. */
export function subjectOf(complex: string): string {
  const s = complex.trim()
  let depth = 0
  let last = 0
  for (let j = 0; j < s.length; j++) {
    const c = s[j]!
    if (c === '"' || c === "'") { j = skipString(s, j) - 1; continue }
    if (c === '\\') { j++; continue }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~' || (c === '|' && s[j + 1] === '|'))) last = j + 1
  }
  return s.slice(last).trim()
}

interface Simple { kind: 'tag' | 'id' | 'class' | 'attr' | 'pseudo-class' | 'pseudo-element'; name: string; arg?: string; /** Where it sits in the compound. */ start: number; end: number }

const IDENT = /^(?:\\.|[\w-]|[^\x00-\x7f])+/

/** The simple selectors of one compound, in order. */
export function simplesOf(compound: string): Simple[] {
  const out: Simple[] = []
  let i = 0
  const s = compound
  const ident = (): string => {
    const m = IDENT.exec(s.slice(i))
    if (!m) return ''
    i += m[0].length
    return m[0]
  }
  const parens = (): string | undefined => {
    if (s[i] !== '(') return undefined
    let depth = 0
    const start = i + 1
    for (; i < s.length; i++) {
      const c = s[i]!
      if (c === '"' || c === "'") { i = skipString(s, i) - 1; continue }
      if (c === '\\') { i++; continue }
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) { i++; return s.slice(start, i - 1) }
    }
    return s.slice(start)
  }
  while (i < s.length) {
    const c = s[i]!
    const start = i
    if (c === '#') { i++; out.push({ kind: 'id', name: ident(), start, end: i }); continue }
    if (c === '.') { i++; out.push({ kind: 'class', name: ident(), start, end: i }); continue }
    if (c === '[') {
      const end = (() => { for (let j = i + 1; j < s.length; j++) { const d = s[j]!; if (d === '"' || d === "'") { j = skipString(s, j) - 1; continue } if (d === ']') return j } return s.length })()
      const inner = s.slice(i + 1, end).trim()
      i = end + 1
      out.push({ kind: 'attr', name: (/^(?:[\w-]*\|)?((?:\\.|[\w-])+)/.exec(inner)?.[1] ?? inner).toLowerCase(), start, end: i })
      continue
    }
    if (c === ':') {
      const element = s[i + 1] === ':'
      i += element ? 2 : 1
      const name = ident().toLowerCase()
      const arg = parens()
      // The four pseudo-elements CSS 2 wrote with one colon.
      const legacy = !element && arg === undefined && (name === 'before' || name === 'after' || name === 'first-line' || name === 'first-letter')
      out.push({ kind: element || legacy ? 'pseudo-element' : 'pseudo-class', name, ...(arg !== undefined ? { arg } : {}), start, end: i })
      continue
    }
    // The nesting selector stands for another rule's subject: no key of its own.
    if (c === '&') { i++; continue }
    // A type selector: `tag`, `*`, or either behind a namespace prefix (`ns|tag`, `*|*`, `|tag`).
    let name = c === '*' ? (i++, '*') : c === '|' ? '' : ident()
    if (c !== '*' && c !== '|' && !name) throw new Error(`css-subject-keys: cannot read "${compound}" at ${i}`)
    if (s[i] === '|' && s[i + 1] !== '|') { i++; name = s[i] === '*' ? (i++, '*') : ident() }
    if (name && name !== '*') out.push({ kind: 'tag', name: name.toLowerCase(), start, end: i })
  }
  return out
}

// Pseudo-classes and pseudo-elements Blink files apart from the universal rules (rule_set.cc).
const BLINK_PSEUDO_CLASS_BUCKETS = new Set(['link', 'visited', 'any-link', '-webkit-any-link', 'focus', 'focus-visible', 'host', 'host-context', 'root'])
const BLINK_PSEUDO_ELEMENT_BUCKETS = new Set(['part', 'slotted', 'cue', 'placeholder', 'file-selector-button', 'details-content'])
// `::-webkit-*` names that are their own pseudo-element type, not a UA shadow part: they stay universal.
const WEBKIT_NOT_SHADOW_PART = /^-webkit-(?:scrollbar|resizer)/

function bucketOf(simples: Simple[], lookInside: boolean, depth = 0): Bucket {
  const found = new Set<Bucket>()
  for (const s of simples) {
    if (s.kind === 'id') found.add('id')
    else if (s.kind === 'class') found.add('class')
    else if (s.kind === 'attr') found.add('attr')
    else if (s.kind === 'tag') found.add('tag')
    else if (s.kind === 'pseudo-element') {
      if (BLINK_PSEUDO_ELEMENT_BUCKETS.has(s.name) || ((s.name.startsWith('-webkit-') || s.name.startsWith('-internal-')) && !WEBKIT_NOT_SHADOW_PART.test(s.name))) found.add('pseudo')
    } else if (BLINK_PSEUDO_CLASS_BUCKETS.has(s.name)) found.add('pseudo')
    else if (lookInside && (s.name === 'is' || s.name === 'where') && s.arg !== undefined && depth < 8) {
      // One argument: Blink files the rule as if the argument's subject were written here.
      const args = splitTop(s.arg, ',')
      if (args.length === 1) { const inner = bucketOf(simplesOf(subjectOf(args[0]!)), true, depth + 1); if (inner !== 'universal') found.add(inner) }
    }
  }
  for (const b of ['id', 'class', 'attr', 'pseudo', 'tag'] as const) if (found.has(b)) return b
  return 'universal'
}

/** What a universal subject is made of, coarsely: the families the report and the fix go by. */
function shapeOf(simples: Simple[]): string {
  if (simples.length === 0) return '*'
  const parts = simples.map((s) => {
    if (s.kind === 'pseudo-element') return s.name === 'highlight' ? '::highlight()' : `::${s.name}`
    if (s.kind === 'pseudo-class') {
      if (s.arg === undefined) return `:${s.name}`
      if (s.name === 'is' || s.name === 'where') return `:${s.name}(${splitTop(s.arg, ',').length === 1 ? 'one' : 'list'})`
      return `:${s.name}()`
    }
    return s.kind
  })
  return [...new Set(parts)].join('')
}

/** The subject of one complex selector and how each engine can file its rule. */
export function subjectKey(complex: string): SubjectKey {
  const subject = subjectOf(complex)
  const simples = simplesOf(subject)
  const keyed = simples.some((s) => s.kind === 'id' || s.kind === 'class' || s.kind === 'attr' || s.kind === 'tag')
  const blinkBucket = bucketOf(simples, true)
  const tag = blinkBucket === 'tag' ? simples.find((s) => s.kind === 'tag')?.name : undefined
  return { subject, keyed, ownBucket: bucketOf(simples, false), blinkBucket, shape: keyed ? '' : shapeOf(simples), ...(tag ? { tagOnly: tag } : {}) }
}

// ── Rules on a highlight pseudo-element ─────────────────────────────────────────────────────

/** The highlight pseudo-elements: the browser keeps a style for each beside the element's own. */
const HIGHLIGHT_PSEUDO = /^(?:selection|highlight|target-text|spelling-error|grammar-error|search-text)$/i

/** Where a rule on a highlight pseudo-element stands (see `highlightRulePlace`). */
export type HighlightRulePlace = 'alone' | 'on' | 'under'

/**
 * Where a rule on a highlight pseudo-element (`::selection`, `::highlight(x)`, ...) stands, or
 * null for any other rule.
 *
 *  - 'alone': the pseudo-element is the whole selector (`::selection`, `*::highlight(x)`). Blink
 *    then keeps one highlight style for a whole subtree: a child takes its parent's.
 *  - 'on': it hangs on a subject with a key of its own (`.chip::selection`): the elements that
 *    match and their children get every highlight style resolved again (::selection and each
 *    ::highlight name that has a rule), which a class on a few elements can afford.
 *  - 'under': the subject has no key and something stands before, beside or after the
 *    pseudo-element (`.box ::selection`, `.box > *::selection`, `:not(.a)::selection`,
 *    `[data-theme="dark"] ::highlight(x)`, `::selection:window-inactive`): it matches whole subtrees, so every element in them
 *    pays for every highlight style, on every style recalc (Blink, element.cc
 *    CalculateHighlightRecalc and element_rule_collector.cc DidMatchRule: a highlight rule is
 *    "universal" only when nothing stands before or after the pseudo-element).
 */
export function highlightRulePlace(complex: string): HighlightRulePlace | null {
  const selector = complex.trim()
  const subject = subjectOf(selector)
  let simples: Simple[]
  try { simples = simplesOf(subject) } catch { return null }
  // Anywhere in the subject: a pseudo-class may follow it (`::selection:window-inactive`).
  const at = simples.findIndex((s) => s.kind === 'pseudo-element' && HIGHLIGHT_PSEUDO.test(s.name))
  if (at < 0) return null
  const before = simples.slice(0, at)
  if (before.some((s) => s.kind === 'id' || s.kind === 'class' || s.kind === 'attr' || s.kind === 'tag')) return 'on'
  return before.length === 0 && at === simples.length - 1 && subject === selector ? 'alone' : 'under'
}

// ── Reading a selector whole ─────────────────────────────────────────────────────────────────

/**
 * The readers above take a selector apart by a few characters (a space, a bracket, a colon), which
 * is enough to say where an engine files a rule and not enough to write one: they read `\31 0` (the
 * class "10") as two compounds, and a namespace bar as nothing. Before the rewrite touches a
 * selector, this second reader reads it by the grammar, from the first character to the last, and
 * writes it back from what it read. The rewrite acts only when the two texts are the same and both
 * readers name the same simple selectors in the subject.
 *
 * It reads: tags, `*`, ids, classes, attributes (name, operator, value, the `i` flag),
 * pseudo-classes without arguments, `:is()`, `:where()`, `:not()` and `:has()` of selectors it
 * reads, `:nth-*()` with an optional `of`, `:lang()`, `:dir()`, `:state()`, pseudo-elements, and
 * `::highlight()`. Not read, so left as written: an escape, a namespace prefix, the nesting
 * selector, a column combinator, any other functional pseudo-class or pseudo-element (`::part()`
 * and `::slotted()` among them: an engine files a rule that ends in one apart already, so the
 * rewrite has nothing to do there), an unquoted attribute value that is no identifier, and
 * anything that does not end where its brackets say.
 *
 * Where an engine's own grammar is narrower than the plain reading, this reader takes the narrow
 * one, so nothing it reads is read otherwise by an engine:
 *  - a pseudo-element ends its selector. Nothing stands after one (an engine takes a few
 *    pseudo-classes there and forgives a list away: `.x ::before:is(.a, .b)` matches nothing), and
 *    none stands inside a list or before a combinator;
 *  - an `:nth-*()` formula is read only spelled without a space and in lower case (`2n+1`, `-n+3`,
 *    `odd`, `+5`): `+ 5` is no formula to an engine, `2n + 1` is one, and telling the two apart is
 *    the engine's business;
 *  - what an engine does not read drops the whole rule, unless it stands inside `:is()` or
 *    `:where()`, which forgive it. A rule the engine drops is not the rewrite's to touch, so outside
 *    those two lists a pseudo-class or a pseudo-element is read only by a name every engine the
 *    page runs in knows (ENGINE_PSEUDO_CLASSES, ENGINE_PSEUDO_ELEMENTS), `:lang()` only with one
 *    plain name, and an attribute's `s` flag nowhere. Inside them any name is read: the engine
 *    forgives the argument away or keeps it, and the rewrite leaves that to it (keySubject's
 *    second form keeps the list whole).
 * READER_FORMS names every form it takes. tests/web/css-subject-forms.ts holds selectors written in
 * each of them, and the browser guard has both engines judge what the rewrite makes of every one:
 * a form taken here and not written there fails tests/web/css-subject-keys.test.ts.
 */
interface ReadSimple { kind: Simple['kind'] | 'universal'; name: string; text: string }
interface ReadCompound { simples: ReadSimple[]; text: string; element: boolean }
interface ReadSelector { compounds: ReadCompound[]; text: string }

/** Every form the strict reader takes (SelectorReader.take is called with one of these, and with nothing else). */
export const READER_FORMS = [
  'tag', 'universal', 'id', 'class',
  'attribute', 'attribute =', 'attribute ~=', 'attribute ^=', 'attribute $=', 'attribute *=',
  'attribute value as a string', 'attribute value as a name', 'attribute flag i',
  'pseudo-class',
  ':is()', ':where()', ':not()', ':has()', ':has() with a leading combinator',
  ':nth-child()', ':nth-last-child()', ':nth-of-type()', ':nth-last-of-type()',
  'nth even or odd', 'nth integer', 'nth An', 'nth An+B', 'nth of',
  ':lang()', ':dir()', ':state()',
  'pseudo-element', 'pseudo-element with one colon', '::highlight()',
  'descendant', 'child', 'next sibling', 'later sibling',
] as const
export type ReaderForm = (typeof READER_FORMS)[number]
const COMBINATOR_FORM: Record<string, ReaderForm> = { '>': 'child', '+': 'next sibling', '~': 'later sibling' }

const NAME_START = /[A-Za-z_\u0080-\uffff]/
const NAME_CHAR = /[\w\-\u0080-\uffff]/
/** The `:nth-*()` formulas, as the text must start: no space inside, lower case, and ended by what follows. */
const NTH_FORMS: Array<[form: ReaderForm, re: RegExp]> = [
  ['nth even or odd', /^(?:even|odd)(?![\w+-])/],
  ['nth An+B', /^[+-]?\d*n[+-]\d+(?![\w+-])/],
  ['nth An', /^[+-]?\d*n(?![\w+-])/],
  ['nth integer', /^[+-]?\d+(?![\w+-])/],
]
const SELECTOR_LISTS = new Set(['is', 'where', 'not', 'has'])
/** The lists that forgive an argument the engine does not read. `:not()`, `:has()` and `of` do not. */
const FORGIVING_LISTS = new Set(['is', 'where'])
const NTH = /^nth-(?:last-)?(?:child|of-type)$/
const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter'])
/**
 * Pseudo-classes every engine that parses `:is()` parses too. The list is closed on purpose:
 * `:is()` drops an argument it cannot parse and keeps the others, a plain selector list drops the
 * whole rule, so only what no engine can fail to parse may stand outside the `:is()` or `:where()`
 * (`:focus-visible` came later than `:is()`: it stays inside). `:link` and `:visited` are left out too:
 * engines guard what a page can learn of a visited link, and whether one inside `:is()` and one at
 * the top of a compound are held to the same rules was not read, so they stay where they were written.
 */
export const PLAIN_PSEUDO_CLASSES: ReadonlySet<string> = new Set([
  'hover', 'active', 'focus', 'focus-within', 'disabled', 'enabled', 'checked', 'indeterminate',
  'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type', 'empty', 'root',
  'any-link', 'target', 'read-only', 'read-write', 'placeholder-shown', 'required', 'optional', 'valid', 'invalid',
])
/**
 * The pseudo-classes without parentheses the strict reader takes outside `:is()` and `:where()`:
 * the plain ones, and the ones every engine the page runs in has known for years. An unknown one
 * there drops the whole rule in the engine, and such a rule is left as written.
 */
export const ENGINE_PSEUDO_CLASSES: ReadonlySet<string> = new Set([...PLAIN_PSEUDO_CLASSES, 'focus-visible', 'link', 'visited'])
/**
 * The pseudo-elements the strict reader takes, and any `::-webkit-` name besides (an engine keeps
 * a rule on one of those it does not know). Another name drops the whole rule in an engine that
 * does not know it, or is one a rule is filed apart by already (`::placeholder`, `::part()`).
 */
export const ENGINE_PSEUDO_ELEMENTS: ReadonlySet<string> = new Set(['before', 'after', 'first-line', 'first-letter', 'selection', 'marker'])

class SelectorReader {
  i = 0
  s: string
  /** The forms taken so far (READER_FORMS). */
  forms = new Set<ReaderForm>()
  /** How deep inside the parentheses of a list the reader stands. */
  nested = 0
  /** How many of those lists forgive what an engine does not read (`:is()`, `:where()`). */
  forgiving = 0
  constructor(s: string) { this.s = s }
  take(form: ReaderForm): void { this.forms.add(form) }
  done(): boolean { return this.i >= this.s.length }
  peek(): string { return this.s[this.i] ?? '' }
  space(): boolean { const from = this.i; while (/\s/.test(this.peek())) this.i++; return this.i > from }

  ident(): string | null {
    const { s } = this
    let j = this.i
    if (s.startsWith('--', j)) j += 2
    else { if (s[j] === '-') j++; if (!NAME_START.test(s[j] ?? '')) return null; j++ }
    while (j < s.length && NAME_CHAR.test(s[j]!)) j++
    const out = s.slice(this.i, j)
    this.i = j
    return out
  }

  /** A quoted string with no escape and no line end in it. */
  string(): string | null {
    const quote = this.peek()
    if (quote !== '"' && quote !== "'") return null
    const end = this.s.indexOf(quote, this.i + 1)
    if (end < 0) return null
    const out = this.s.slice(this.i, end + 1)
    if (/[\\\n\r\f]/.test(out)) return null
    this.i = end + 1
    return out
  }

  /** A comma-separated list of complex selectors up to the `)` that closes it (not consumed); `relative`: each may open with a combinator. */
  list(relative = false, forgives = false): string | null {
    this.nested++
    if (forgives) this.forgiving++
    const out = this.items(relative)
    if (forgives) this.forgiving--
    this.nested--
    return out
  }

  items(relative: boolean): string | null {
    const parts: string[] = []
    for (;;) {
      this.space()
      let lead = ''
      if (relative && /[>+~]/.test(this.peek())) { lead = this.peek(); this.i++; this.space(); this.take(':has() with a leading combinator') }
      const one = this.complex()
      if (!one) return null
      parts.push(lead + one.text)
      this.space()
      if (this.peek() === ',') { this.i++; continue }
      return this.peek() === ')' ? parts.join(',') : null
    }
  }

  /** What stands between the parentheses of a functional pseudo-class or pseudo-element, written back; null when not read. */
  args(name: string, element: boolean): string | null {
    this.space()
    let out: string | null = null
    if (!element && SELECTOR_LISTS.has(name)) out = this.list(name === 'has', FORGIVING_LISTS.has(name))
    else if (!element && NTH.test(name)) {
      const rest = this.s.slice(this.i)
      const form = NTH_FORMS.find(([, re]) => re.test(rest))
      if (!form) return null
      const formula = form[1].exec(rest)![0]
      this.i += formula.length
      this.take(form[0])
      out = formula
      if (this.space() && /^of\s/.test(this.s.slice(this.i))) {
        if (!/child$/.test(name)) return null
        this.i += 2
        const list = this.list()
        if (list === null) return null
        this.take('nth of')
        out = `${formula} of ${list}`
      }
    } else if ((!element && (name === 'lang' || name === 'dir' || name === 'state')) || (element && name === 'highlight')) out = this.ident()
    if (out === null) return null
    this.space()
    return this.peek() === ')' ? out : null
  }

  simple(): ReadSimple | null {
    const c = this.peek()
    if (c === '#' || c === '.') {
      this.i++
      const name = this.ident()
      if (name) this.take(c === '#' ? 'id' : 'class')
      return name ? { kind: c === '#' ? 'id' : 'class', name, text: c + name } : null
    }
    if (c === '[') {
      this.i++
      this.space()
      const name = this.ident()
      if (!name) return null
      this.space()
      let rest = ''
      const op = /^[~^$*]?=/.exec(this.s.slice(this.i))?.[0]
      if (op) {
        this.i += op.length
        this.space()
        const quoted = this.string()
        const value = quoted ?? this.ident()
        if (!value) return null
        this.take(`attribute ${op}` as ReaderForm)
        this.take(quoted ? 'attribute value as a string' : 'attribute value as a name')
        rest = op + value
        if (this.space() && /[iI]/.test(this.peek()) && /[\s\]]/.test(this.s[this.i + 1] ?? '')) { this.take('attribute flag i'); rest += ' ' + this.peek(); this.i++; this.space() }
      }
      if (this.peek() !== ']') return null
      this.i++
      this.take('attribute')
      return { kind: 'attr', name: name.toLowerCase(), text: `[${name}${rest}]` }
    }
    if (c === ':') {
      const element = this.s[this.i + 1] === ':'
      this.i += element ? 2 : 1
      const written = this.ident()
      if (!written) return null
      const name = written.toLowerCase()
      let text = (element ? '::' : ':') + written
      if (this.peek() === '(') {
        this.i++
        const inner = this.args(name, element)
        if (inner === null) return null
        this.i++
        text += `(${inner})`
        // args() reads these names and no other, so the name with its colons is one of READER_FORMS.
        this.take(`${element ? '::' : ':'}${name}()` as ReaderForm)
        return { kind: element ? 'pseudo-element' : 'pseudo-class', name, text }
      }
      if (!element && (SELECTOR_LISTS.has(name) || NTH.test(name))) return null
      const legacy = !element && LEGACY_PSEUDO_ELEMENTS.has(name)
      // Outside a forgiving list a name the engines do not know drops the rule: not read.
      if (element ? !ENGINE_PSEUDO_ELEMENTS.has(name) && !name.startsWith('-webkit-') : !legacy && this.forgiving === 0 && !ENGINE_PSEUDO_CLASSES.has(name)) return null
      this.take(element ? 'pseudo-element' : legacy ? 'pseudo-element with one colon' : 'pseudo-class')
      return { kind: element || legacy ? 'pseudo-element' : 'pseudo-class', name, text }
    }
    return null
  }

  compound(): ReadCompound | null {
    const simples: ReadSimple[] = []
    if (this.peek() === '*') { this.i++; this.take('universal'); simples.push({ kind: 'universal', name: '*', text: '*' }) } else {
      const from = this.i
      const tag = this.ident()
      if (tag) { this.take('tag'); simples.push({ kind: 'tag', name: tag.toLowerCase(), text: tag }) } else this.i = from
    }
    let element = false
    while (/[#.[:]/.test(this.peek())) {
      // A pseudo-element ends its selector: nothing is read after one.
      if (element) return null
      const one = this.simple()
      if (!one) return null
      if (one.kind === 'pseudo-element') {
        // None inside a list: an engine forgives it away there, or refuses the whole selector.
        if (this.nested > 0) return null
        element = true
      }
      simples.push(one)
    }
    return simples.length ? { simples, text: simples.map((s) => s.text).join(''), element } : null
  }

  complex(): ReadSelector | null {
    const compounds: ReadCompound[] = []
    let text = ''
    for (;;) {
      const one = this.compound()
      if (!one) return null
      compounds.push(one)
      text += one.text
      const gap = this.space()
      const c = this.peek()
      const more = c === '>' || c === '+' || c === '~' ? c : gap && c !== '' && c !== ',' && c !== ')' ? ' ' : ''
      if (!more) return { compounds, text }
      // A pseudo-element is the last thing of a selector.
      if (one.element) return null
      if (more === ' ') this.take('descendant'); else { this.i++; this.space(); this.take(COMBINATOR_FORM[more]!) }
      text += more
    }
  }
}

/**
 * A selector's text with the white space that says nothing taken out, strings left as they are:
 * every run one space, and none inside a parenthesis or a bracket's edge, nor beside a combinator,
 * a comma or an attribute operator. A space before `(` or `[` and after `)` or `]` stays: there it
 * is the descendant combinator.
 */
function squeezed(selector: string): string {
  const s = selector.trim()
  const squeeze = (plain: string): string => plain.replace(/\s+/g, ' ').replace(/([([]) /g, '$1').replace(/ ([)\]])/g, '$1').replace(/ ?([>+~,]|[~^$*]?=) ?/g, '$1')
  let out = ''
  let from = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '"' && s[i] !== "'") continue
    const end = skipString(s, i)
    out += squeeze(s.slice(from, i)) + s.slice(i, end)
    from = end
    i = end - 1
  }
  return out + squeeze(s.slice(from))
}

/**
 * True when the strict reader reads this complex selector from end to end, writes it back as it
 * stood (white space apart), and names the same simple selectors in its subject as `simplesOf`
 * does. Anything else the rewrite leaves as written.
 */
export function readsWhole(complex: string): boolean {
  return formsRead(complex) !== null
}

/** The forms the strict reader took to read this complex selector whole (READER_FORMS), or null when it did not. */
export function formsRead(complex: string): ReaderForm[] | null {
  if (/[\\|&]/.test(complex)) return null
  const reader = new SelectorReader(complex.trim())
  const read = reader.complex()
  if (!read || !reader.done()) return null
  // Strings hold what they hold: the comparison squeezes only what is outside them.
  if (read.text !== squeezed(complex)) return null
  try {
    const mine = read.compounds.at(-1)!.simples.filter((s) => s.kind !== 'universal').map((s) => `${s.kind} ${s.name.toLowerCase()}`)
    const theirs = simplesOf(subjectOf(tidy(complex))).map((s) => `${s.kind} ${s.name.toLowerCase()}`)
    return mine.length === theirs.length && mine.every((m, k) => m === theirs[k]) ? READER_FORMS.filter((f) => reader.forms.has(f)) : null
  } catch { return null }
}

// ── Giving a list subject its keys ───────────────────────────────────────────────────────────

export type Specificity = [ids: number, classes: number, tags: number]

/** Whitespace outside strings collapsed: a selector read the same however its lines were broken. */
function tidy(selector: string): string {
  let out = ''
  let gap = false
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]!
    if (/\s/.test(c)) { gap = out !== ''; continue }
    if (gap) { out += ' '; gap = false }
    if (c === '"' || c === "'") { const end = skipString(selector, i); out += selector.slice(i, end); i = end - 1 } else if (c === '\\') { out += selector.slice(i, i + 2); i++ } else out += c
  }
  return out
}

/** Functional pseudo-classes that weigh what their heaviest argument weighs (Selectors 4). */
const WEIGHS_ITS_ARGUMENT = new Set(['is', 'not', 'has'])
/** Ones whose weight is their own business (a shadow host, a legacy list): not worked out here. */
const WEIGHT_NOT_READ = new Set(['host', 'host-context', 'matches', '-webkit-any', '-moz-any', 'any'])

/** The heaviest of a selector list, compared ids first, then classes, then tags; null when one is not read. */
function heaviest(list: string): Specificity | null {
  let most: Specificity = [0, 0, 0]
  for (const one of splitTop(list, ',')) {
    const spec = specificityOf(one)
    if (!spec) return null
    if (spec[0] !== most[0] ? spec[0] > most[0] : spec[1] !== most[1] ? spec[1] > most[1] : spec[2] > most[2]) most = spec
  }
  return most
}

/** The specificity of one complex selector (Selectors 4), or null when it holds something not read here. */
export function specificityOf(selector: string): Specificity | null {
  const total: Specificity = [0, 0, 0]
  let rest = tidy(selector)
  try {
    while (rest) {
      const compound = subjectOf(rest)
      if (!compound || /[|&]/.test(compound.replace(/\[[^\]]*\]/g, ''))) return null
      for (const s of simplesOf(compound)) {
        if (s.kind === 'id') total[0]++
        else if (s.kind === 'class' || s.kind === 'attr') total[1]++
        else if (s.kind === 'tag' || s.kind === 'pseudo-element') total[2]++
        else if (s.name === 'where') continue
        else if (WEIGHT_NOT_READ.has(s.name)) return null
        else if (s.arg !== undefined && WEIGHS_ITS_ARGUMENT.has(s.name)) {
          const most = heaviest(s.arg)
          if (!most) return null
          total[0] += most[0]; total[1] += most[1]; total[2] += most[2]
        } else if (s.arg !== undefined && /^nth-(?:last-)?child$/.test(s.name) && / of /.test(s.arg)) {
          const most = heaviest(s.arg.slice(s.arg.indexOf(' of ') + 4))
          if (!most) return null
          total[0] += most[0]; total[1] += most[1] + 1; total[2] += most[2]
        } else total[1]++
      }
      rest = rest.slice(0, rest.length - compound.length).replace(/[\s>+~]+$/, '')
    }
  } catch { return null }
  return total
}

/**
 * Weight with no say in what matches: `:is(*, P)` matches every element (`*` does) and weighs what
 * its heaviest argument weighs, so it adds exactly P's specificity. P is made to measure.
 */
function weightOnly(d: Specificity): string {
  if (d[0] + d[1] + d[2] === 0) return ''
  return `:is(*, ${'_ '.repeat(Math.max(0, d[2] - 1))}${d[2] > 0 ? '_' : ''}${'#_'.repeat(d[0])}${'._'.repeat(d[1])})`
}

/**
 * Every engine that parses `:is()` reads this selector: tags, ids, classes, attributes, the plain
 * pseudo-classes, `:nth-*()` without `of`, and `:is()`, `:where()`, `:not()` of such selectors.
 * A list of these weighs the same in every engine; one that holds anything else (`:has()`, a newer
 * pseudo-class) can lose an argument in an engine that cannot read it, and its weight with it.
 */
function readEverywhere(selector: string, depth = 0): boolean {
  if (depth > 8) return false
  let rest = selector.trim()
  try {
    while (rest) {
      const compound = subjectOf(rest)
      if (!compound || /[|&]/.test(compound.replace(/\[[^\]]*\]/g, ''))) return false
      for (const s of simplesOf(compound)) {
        if (s.kind === 'tag' || s.kind === 'id' || s.kind === 'class') continue
        // A case flag other than `i` is not read by every engine.
        if (s.kind === 'attr') { if (/["'\s][a-hj-zA-HJ-Z]\s*\]$/.test(compound.slice(s.start, s.end))) return false; continue }
        if (s.kind === 'pseudo-element') return false
        if (s.arg === undefined) { if (!PLAIN_PSEUDO_CLASSES.has(s.name)) return false; continue }
        if (s.name === 'is' || s.name === 'where' || s.name === 'not') { if (!splitTop(s.arg, ',').every((a) => readEverywhere(a, depth + 1))) return false; continue }
        if (/^nth-(?:last-)?(?:child|of-type)$/.test(s.name) && !/ of /.test(s.arg)) continue
        return false
      }
      rest = rest.slice(0, rest.length - compound.length).replace(/[\s>+~]+$/, '')
    }
  } catch { return false }
  return true
}

/**
 * `head subject` with the subject's list replaced by one of its arguments, written so that the
 * subject carries a key of its own: the argument's own tag, id, classes and attributes stand in
 * the subject (K), the whole argument follows inside `:where()` unless it is nothing but K and
 * plain pseudo-classes, and `:is(*, P)` makes up the weight the list had (`most`). Null when the
 * argument's subject names no tag, id, class or attribute, or already weighs more than the list in
 * one column (a tag where the list's heaviest is a class).
 */
function ownKeyForm(head: string, before: string, after: string, arg: string, most: Specificity): string | null {
  const subject = subjectOf(arg)
  if (/[|&]/.test(subject.replace(/\[[^\]]*\]/g, ''))) return null
  let parts: Simple[]
  try { parts = simplesOf(subject) } catch { return null }
  const isKey = (s: Simple) => s.kind === 'tag' || s.kind === 'id' || s.kind === 'class' || s.kind === 'attr'
  const keys = parts.filter(isKey)
  if (keys.length === 0) return null
  // The argument written out whole: one compound of keys and plain pseudo-classes.
  const whole = subject === arg && parts.every((s) => isKey(s) || (s.kind === 'pseudo-class' && s.arg === undefined && PLAIN_PSEUDO_CLASSES.has(s.name)))
  const stands = whole ? parts : keys
  const weight: Specificity = [0, 0, 0]
  for (const s of stands) weight[s.kind === 'id' ? 0 : s.kind === 'tag' ? 2 : 1]++
  const left: Specificity = [most[0] - weight[0], most[1] - weight[1], most[2] - weight[2]]
  if (left.some((n) => n < 0)) return null
  const text = (s: Simple) => subject.slice(s.start, s.end)
  // A tag leads its compound, and a bare `*` before the list goes.
  const tag = stands.find((s) => s.kind === 'tag')
  const lead = before.startsWith('*') ? before.slice(1) : before
  return `${head}${tag ? text(tag) : ''}${stands.filter((s) => s !== tag).map(text).join('')}${lead}${whole ? '' : `:where(${arg})`}${weightOnly(left)}${after}`
}

/**
 * One complex selector whose subject is a list, as the equivalent selectors whose subjects carry a
 * key; any other selector comes back alone, unchanged.
 *
 * The subject's first `:is(a, b, ...)` (one argument or more) or `:where(a, b, ...)` is taken
 * apart, one selector per argument, when every argument's own subject has a key:
 *  - `:is(a, b)` becomes, per argument, `K:where(a):is(*, P)` (ownKeyForm): K is the tag, id,
 *    classes and attributes of `a`'s own subject, so every engine files the rule under them; an
 *    element that is K and matches `a` is an element that matches `a`; and the weight is K's plus
 *    P's, made equal to what the list weighed (its heaviest argument). Most come out plain:
 *    `X :is(.a, .b)` is `X .a` and `X .b`, since `.a` is its own K and weighs what the list did;
 *  - an argument that cannot stand that way (a tag beside a class: a tag's weight cannot be taken
 *    back) becomes `:where(a):is(a, b)`: the same elements and the same weight, filed under `a`'s
 *    key by the engines that look inside a one-argument `:where()`;
 *  - `:where(a, b)` becomes `:where(a)` and `:where(b)`: the same elements, weight still 0, filed
 *    likewise only by those engines (a key outside the `:where()` would add weight).
 * The first form is used only for a list every engine reads alike (readEverywhere), so the weight
 * worked out here is the weight in each of them; nothing it writes outside `:is()` and `:where()`
 * can fail to parse (tags, ids, classes, attributes, a closed list of pseudo-classes).
 * The selectors stay in the rule they came from, so the order of rules does not change either.
 *
 * Only a selector read whole is taken apart (`readsWhole`), and only into selectors read whole:
 * what is written wrongly here is a selector no engine parses, and a selector list with one such
 * selector in it loses its whole rule, with no test of the app to show it.
 *
 * A list whose arguments take the second form is written out whole once for each of them. Past
 * MAX_LIST_WRITTEN_AGAIN characters of list written again (arguments in that form times the
 * list's length) the selector is left as written.
 */
export const MAX_LIST_WRITTEN_AGAIN = 4096

export function keySubject(complex: string): string[] {
  const asWritten = complex.trim()
  if (!/:(?:is|where)\(/i.test(asWritten) || !readsWhole(complex)) return [asWritten]
  const sel = tidy(complex)
  let key: SubjectKey
  try { key = subjectKey(sel) } catch { return [asWritten] }
  if (key.ownBucket !== 'universal') return [asWritten]
  const simples = simplesOf(key.subject)
  const lists = simples.filter((s) => s.kind === 'pseudo-class' && (s.name === 'is' || s.name === 'where') && s.arg !== undefined)
  // Filed already through a one-argument `:where()` (this rewrite's own second form): nothing to add.
  if (lists.some((s) => s.name === 'where' && splitTop(s.arg!, ',').length === 1)) return [asWritten]
  const list = lists.find((s) => s.name === 'is' || splitTop(s.arg!, ',').length > 1)
  if (!list) return [asWritten]
  const args = splitTop(list.arg!, ',')
  const filed = (a: string): boolean => { try { return subjectKey(a).blinkBucket !== 'universal' } catch { return false } }
  if (args.length === 0 || !args.every(filed)) return [asWritten]
  const head = sel.slice(0, sel.length - key.subject.length)
  const before = key.subject.slice(0, list.start)
  const after = key.subject.slice(list.end)
  let out: string[]
  if (list.name === 'where') {
    out = args.map((a) => `${head}${before}:where(${a})${after}`)
  } else {
    // The list's weight is worked out only when it is the same in every engine.
    const most = args.every((a) => readEverywhere(a)) ? heaviest(list.arg!) : null
    let whole = 0
    out = args.map((a) => (most && ownKeyForm(head, before, after, a, most)) || (args.length > 1 ? (whole++, `${head}${before}:where(${a}):is(${args.join(', ')})${after}`) : sel))
    // The second form writes the whole list once per argument: a long list of them grows by its square.
    if (whole * list.arg!.length > MAX_LIST_WRITTEN_AGAIN) return [asWritten]
  }
  // Every selector written must be filed under a key and read whole in its turn, or the rule is left as it was.
  if (!out.every((o) => filed(o) && readsWhole(o))) return [asWritten]
  return out.length === 1 && out[0] === sel ? [asWritten] : out
}

/** A rule's selector list with every list subject taken apart (keySubject); the same string when nothing changes. */
export function keySubjects(selectorList: string): string {
  if (!/:(?:is|where)\(/i.test(selectorList)) return selectorList
  const parts = splitTop(selectorList, ',')
  const next = parts.flatMap(keySubject)
  return next.length === parts.length && next.every((s, i) => s === parts[i]) ? selectorList : next.join(', ')
}

/**
 * True when a sheet's text declares a namespace (`@namespace`). The tests ask this of each file of
 * web/src; the build asks the sheet PostCSS parsed (keyedSubjects: a top-level `@namespace` of the
 * root, which also holds what the sheet imports). tests/web/css-subject-keys.test.ts keeps web/src
 * free of any, so the two cannot disagree there.
 */
export function declaresNamespace(css: string): boolean {
  return /@namespace\b/i.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))
}

/** The PostCSS nodes the plugin reads, written out so this module needs no package. */
interface SheetNode { type?: string; name?: string; parent?: SheetNode | undefined; nodes?: SheetNode[] | undefined }
export interface KeyedSubjectsRule { selector: string; parent?: SheetNode | undefined; source?: { input?: { file?: string | undefined } | undefined } | undefined }
export interface KeyedSubjectsPlugin {
  postcssPlugin: string
  Rule(rule: KeyedSubjectsRule): void
  /** How many sheets under `under` it was handed a rule of. */
  sheets(): number
}

const slashed = (file: string): string => file.replace(/\\/g, '/')

/**
 * The PostCSS plugin: the list subjects of the style rules of the sheets under `under` taken apart.
 *
 * Left as written: a sheet from anywhere else (a package's, which Vite also hands to PostCSS, and
 * index.html's inline <style>: the guards of this rewrite read web/src, so nothing would check
 * what it made of them), a rule with no source file, keyframe selectors, and every rule of a sheet
 * that declares a namespace (`@namespace`: a default one narrows what `*` matches, and the weight
 * this rewrite makes up is written with `*`).
 *
 * `real` gives a path as the file system names it (fs.realpathSync): Vite hands PostCSS real
 * paths, so a `under` reached through a link would match no sheet without it. A sheet is under
 * `under` when it is by either name.
 */
export function keyedSubjects(options: { under: string; real?: (file: string) => string }): KeyedSubjectsPlugin {
  const real = (file: string): string => { try { return slashed(options.real ? options.real(file) : file) } catch { return slashed(file) } }
  const dir = (p: string): string => `${p.replace(/\/+$/, '')}/`
  const unders = [...new Set([dir(slashed(options.under)), dir(real(options.under))])]
  /** Each sheet seen, by its path without a query: whether it is under `under`. */
  const mine = new Map<string, boolean>()
  const namespaced = new WeakMap<SheetNode, boolean>()
  return {
    postcssPlugin: 'walnut-keyed-subjects',
    sheets: () => [...mine.values()].filter(Boolean).length,
    Rule(rule) {
      // The file as PostCSS knows it: Vite may leave a query on it (`?inline`).
      const file = rule.source?.input?.file
      if (!file) return
      const plain = slashed(file).split('?')[0]!
      let inside = mine.get(plain)
      if (inside === undefined) {
        const named = real(plain)
        inside = unders.some((u) => plain.startsWith(u) || named.startsWith(u))
        mine.set(plain, inside)
      }
      if (!inside) return
      const parent = rule.parent
      if (parent?.type === 'atrule' && /keyframes$/i.test(parent.name ?? '')) return
      let root = parent
      while (root?.parent) root = root.parent
      if (root) {
        let declared = namespaced.get(root)
        if (declared === undefined) { declared = (root.nodes ?? []).some((n) => n.type === 'atrule' && n.name?.toLowerCase() === 'namespace'); namespaced.set(root, declared) }
        if (declared) return
      }
      const next = keySubjects(rule.selector)
      if (next !== rule.selector) rule.selector = next
    },
  }
}

/**
 * The build's own check that the rewrite reached its sheets (a Vite plugin, for a build only): a
 * build that handed keyedSubjects no sheet under `under` fails. Without it such a build ships
 * every list subject as written and nothing says so but the count of the built-page guard.
 */
export function keyedSubjectsReach(plugin: KeyedSubjectsPlugin, under: string): { name: string; apply: 'build'; buildEnd(error?: Error): void } {
  return {
    name: 'walnut-keyed-subjects-reach',
    apply: 'build',
    buildEnd(error) {
      if (!error && plugin.sheets() === 0) throw new Error(`css-subject-keys: this build handed the rewrite no style sheet under ${under} (keyedSubjects in web/vite.config.ts): every list subject would ship as written. Is the directory reached through a link the build does not follow?`)
    },
  }
}
