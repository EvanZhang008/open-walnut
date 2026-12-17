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
 *    build applies it to every style sheet (`keyedSubjects`, a PostCSS plugin in vite.config.ts),
 *    so the sources keep their lists.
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

const GROUP_AT_RULES = new Set(['media', 'supports', 'layer', 'container', 'scope', 'starting-style', 'document', '-moz-document'])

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
        if (GROUP_AT_RULES.has(name)) walk(j + 1, end, [...at, prelude])
      } else if (prelude) {
        const body = text.slice(j + 1, end)
        if (/\{/.test(body.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ''))) {
          throw new Error(`css-subject-keys: a rule nested in "${prelude.slice(0, 80)}": teach sheetSelectors about nesting before reading this sheet`)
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
 *  - 'under': the subject has no key and something stands before or beside the pseudo-element
 *    (`.box ::selection`, `.box > *::selection`, `:not(.a)::selection`,
 *    `[data-theme="dark"] ::highlight(x)`): it matches whole subtrees, so every element in them
 *    pays for every highlight style, on every style recalc (Blink, element.cc
 *    CalculateHighlightRecalc and element_rule_collector.cc DidMatchRule: a highlight rule is
 *    "universal" only when nothing stands before or after the pseudo-element).
 */
export function highlightRulePlace(complex: string): HighlightRulePlace | null {
  const selector = complex.trim()
  const subject = subjectOf(selector)
  let simples: Simple[]
  try { simples = simplesOf(subject) } catch { return null }
  const last = simples.at(-1)
  if (!last || last.kind !== 'pseudo-element' || !HIGHLIGHT_PSEUDO.test(last.name)) return null
  const rest = simples.slice(0, -1)
  if (rest.some((s) => s.kind === 'id' || s.kind === 'class' || s.kind === 'attr' || s.kind === 'tag')) return 'on'
  return rest.length === 0 && subject === selector ? 'alone' : 'under'
}

// ── Giving a list subject its keys ───────────────────────────────────────────────────────────

type Specificity = [ids: number, classes: number, tags: number]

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
function specificityOf(selector: string): Specificity | null {
  const total: Specificity = [0, 0, 0]
  let rest = selector.trim()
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
 * Pseudo-classes every engine that parses `:is()` parses too. The list is closed on purpose:
 * `:is()` drops an argument it cannot parse and keeps the others, a plain selector list drops the
 * whole rule, so only what no engine can fail to parse may stand outside the `:is()` or `:where()`
 * (`:focus-visible` came later than `:is()`: it stays inside).
 */
const PLAIN_PSEUDO_CLASSES = new Set([
  'hover', 'active', 'focus', 'focus-within', 'disabled', 'enabled', 'checked', 'indeterminate',
  'first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type', 'empty', 'root',
  'link', 'visited', 'any-link', 'target', 'read-only', 'read-write', 'placeholder-shown', 'required', 'optional', 'valid', 'invalid',
])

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
 */
export function keySubject(complex: string): string[] {
  const asWritten = complex.trim()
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
    out = args.map((a) => (most && ownKeyForm(head, before, after, a, most)) || (args.length > 1 ? `${head}${before}:where(${a}):is(${args.join(', ')})${after}` : sel))
  }
  // Every selector written must be filed under a key, or the rule is left as it was.
  if (!out.every(filed)) return [asWritten]
  return out.length === 1 && out[0] === sel ? [asWritten] : out
}

/** A rule's selector list with every list subject taken apart (keySubject); the same string when nothing changes. */
export function keySubjects(selectorList: string): string {
  if (!/:(?:is|where)\(/i.test(selectorList)) return selectorList
  const parts = splitTop(selectorList, ',')
  const next = parts.flatMap(keySubject)
  return next.length === parts.length && next.every((s, i) => s === parts[i]) ? selectorList : next.join(', ')
}

/** The shape of the PostCSS plugin Vite takes, written out so this module needs no package. */
export interface KeyedSubjectsPlugin {
  postcssPlugin: string
  Rule(rule: { selector: string; parent?: { type?: string; name?: string } | undefined }): void
}

/** The PostCSS plugin: every style rule's list subjects taken apart. Keyframe selectors are left alone. */
export function keyedSubjects(): KeyedSubjectsPlugin {
  return {
    postcssPlugin: 'walnut-keyed-subjects',
    Rule(rule) {
      const parent = rule.parent
      if (parent?.type === 'atrule' && /keyframes$/i.test(parent.name ?? '')) return
      const next = keySubjects(rule.selector)
      if (next !== rule.selector) rule.selector = next
    },
  }
}
