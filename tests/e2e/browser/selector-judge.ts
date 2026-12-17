/**
 * The engine as the judge of a selector the build writes out, against the selector it was written as
 * (web/css-subject-keys.ts keySubject). Nothing here reads a selector the way the rewrite does: each
 * question is put to the engine of the page, on a blank page.
 *
 *   kept     Each side goes into a style sheet of its own (`new CSSStyleSheet().replaceSync`), as a
 *            page's sheet would hold it: the engine keeps the rule or drops it. A list inside
 *            `:is()` or `:where()` forgives an argument the engine cannot read, a rule's own list
 *            does not, and `CSS.supports('selector(...)')` forgives nothing, which is why it is not
 *            asked. Kept as written and dropped as shipped, or the other way about, is a fault.
 *            Dropped both ways leaves nothing to compare.
 *   ends     The engine writes each kept selector back (`selectorText`). Both sides end in the same
 *            pseudo-element, or in none.
 *   applies  Both rules go into one sheet, each setting a custom property of its own, and every
 *            element of a small document is asked for both (and its `::before` and `::after`, for a
 *            pair that names one). The document holds the tags, classes, id and attribute that the
 *            generated selectors (tests/web/css-subject-forms.ts) and the spec's edge cases name,
 *            some two hundred elements deep enough for every combinator: for those pairs this is
 *            the comparison. It holds none of the app's own class names, so for the pairs of
 *            web/src it compares next to nothing: "the same elements" is judged for them on the
 *            built page, by the spec's test "every selector the build rewrote matches the elements
 *            its source matches". The part before a pseudo-element is compared the same way, on
 *            the elements.
 *   weighs   `:is(S, *)#probe` matches the probe whatever S is and weighs what S weighs, so two rules
 *            of equal weight are decided by order: written in both orders, each side wins once. S is
 *            the selector as the engine wrote it back, so an argument it forgave away weighs nothing.
 *
 * A pair that cannot be weighed is a fault too ("not weighed"): nothing is set aside.
 */
import type { Page } from '@playwright/test'

export interface RewrittenPair { source: string; shipped: string[] }
export type FaultKind = 'kept' | 'ends' | 'applies' | 'weighs' | 'not weighed'
export interface Fault { pair: number; source: string; kind: FaultKind; says: string }
export interface Judgement {
  pairs: number
  /** Pairs the engine drops as written and as shipped alike (their places in the list given). */
  droppedAlike: number[]
  /** Pairs it keeps both ways: these are compared. */
  compared: number
  /** Of the compared pairs, the ones whose source applies to something in the document. */
  applying: number
  /** Of those, the ones that apply to a `::before` or an `::after`. */
  applyingToPseudo: number
  /** Shipped selectors of the compared pairs, and how many of them match an element of the document. */
  shipped: number
  shippedMatching: number
  /** Shipped selectors weighed against their source. */
  weighed: number
  elements: number
  faults: Fault[]
  ms: number
}

/** The page the judge works on: no sheet but the engine's own. */
export const JUDGE_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>selector judge</title></head><body></body></html>'

/** A pseudo-element at the end of a selector as an engine writes it back, with any pseudo-class after it. */
const PSEUDO_ELEMENT_END = String.raw`(?:::[\w-]+|:(?:before|after|first-line|first-letter))(?:\([^()]*\))?(?::[\w-]+(?:\([^()]*\))?)*$`

/** Each pair judged by the page's engine. The page is JUDGE_PAGE; it is left as it was found. */
export async function judgeRewrites(page: Page, pairs: RewrittenPair[]): Promise<Judgement> {
  return page.evaluate(({ pairs, end }) => {
    const started = performance.now()
    const END = new RegExp(end, 'i')
    const faults: Array<{ pair: number; source: string; kind: 'kept' | 'ends' | 'applies' | 'weighs' | 'not weighed'; says: string }> = []

    /** The selector as this engine keeps it in a style sheet, or null where it drops the rule. */
    const kept = (selector: string): string | null => {
      const sheet = new CSSStyleSheet()
      try { sheet.replaceSync(`${selector}{}`) } catch { return null }
      const rule = sheet.cssRules.length === 1 ? (sheet.cssRules[0] as CSSStyleRule) : null
      return rule && typeof rule.selectorText === 'string' ? rule.selectorText : null
    }
    /** A kept selector cut before the pseudo-element it ends in: `head` matches the elements, `end` names the pseudo-element. */
    const cut = (text: string) => {
      const tail = END.exec(text)?.[0] ?? ''
      const before = text.slice(0, text.length - tail.length)
      // `.x ::before` and `.x > ::before` hang on any element there: the `*` is written out.
      const head = (before === '' || /[\s>+~]$/.test(before) ? `${before}*` : before).trim()
      return { head, end: tail.replace(/\s+/g, '').toLowerCase().replace(/^:(?!:)/, '::') }
    }

    interface Row { pair: number; source: string; shipped: string[]; was: ReturnType<typeof cut>; now: Array<ReturnType<typeof cut>>; ends: boolean; pseudo: boolean }
    const rows: Row[] = []
    const droppedAlike: number[] = []
    pairs.forEach(({ source, shipped }, pair) => {
      const was = kept(source)
      const now = shipped.map(kept)
      const list = shipped.length > 0 && now.every((s) => s !== null) && kept(shipped.join(', ')) !== null
      if (was === null && !list) { droppedAlike.push(pair); return }
      if (was === null) { faults.push({ pair, source, kind: 'kept', says: `this engine drops the rule as written and keeps it as shipped (${shipped.join(' , ')})` }); return }
      if (!list) { faults.push({ pair, source, kind: 'kept', says: `this engine keeps the rule as written (${was}) and drops it as shipped: it does not read ${shipped.filter((_, i) => now[i] === null).join(' , ') || 'the list'}` }); return }
      const row: Row = { pair, source, shipped, was: cut(was), now: now.map((s) => cut(s!)), ends: true, pseudo: /before|after/i.test(`${source} ${shipped.join(' ')}`) }
      const other = row.now.filter((n) => n.end !== row.was.end)
      if (other.length) { row.ends = false; faults.push({ pair, source, kind: 'ends', says: `ends in "${row.was.end}" as written (${was}) and in "${other[0]!.end}" as shipped (${shipped.join(' , ')})` }) }
      else if (row.was.end && [row.was, ...row.now].some((x) => kept(x.head) === null)) { row.ends = false; faults.push({ pair, source, kind: 'ends', says: `the part before "${row.was.end}" is not a selector this engine reads (${was}; ${now.join(' , ')})` }) }
      rows.push(row)
    })

    // The document: the tags, classes, id and attribute the generated and the edge selectors name (not the app's own class names), in trees deep enough for every combinator.
    let seed = 20261217
    const pick = (n: number) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n }
    const TAGS = ['div', 'li', 'span', 'a', 'p', 'i', 'ul', 'input', 'li', 'span']
    const VALUES = [null, null, null, 'b', 'B', 'b,c', 'b-c', 'b) ]c', '']
    const box = document.createElement('div')
    let made = 0
    const make = (depth: number, x: boolean): Element => {
      const tag = TAGS[pick(TAGS.length)]!
      const el = document.createElement(tag)
      made++
      const classes = ['a', 'b', 'c', 'd', 'x', 'y', 'k'].filter((c) => (c === 'x' && x) || pick(3) === 0)
      if (classes.length) el.className = classes.join(' ')
      const value = VALUES[pick(VALUES.length)]
      if (value != null) el.setAttribute('data-a', value)
      if (pick(9) === 0) el.id = 'i'
      const lang = [null, null, 'en', 'fr'][pick(4)]
      if (lang) el.setAttribute('lang', lang)
      const dir = [null, null, null, 'rtl', 'ltr'][pick(5)]
      if (dir) el.setAttribute('dir', dir)
      if (tag === 'a' && pick(2)) el.setAttribute('href', '#judge')
      if (tag === 'input') {
        const input = el as HTMLInputElement
        if (pick(2)) input.type = 'checkbox'
        if (pick(3) === 0) input.checked = true
        if (pick(4) === 0) input.indeterminate = true
        if (pick(3) === 0) input.disabled = true
        if (pick(3) === 0) input.required = true
        if (pick(3) === 0) input.readOnly = true
        if (pick(2)) input.placeholder = 'p'
        return el
      }
      if (depth < 4) for (let n = pick(5); n > 0; n--) el.append(make(depth + 1, false))
      else if (pick(2)) el.textContent = 't'
      return el
    }
    while (made < 240) box.append(make(0, pick(4) !== 0))
    document.body.append(box)
    const elements: Element[] = [document.documentElement, document.body, box, ...box.querySelectorAll('*')]
    const named = (el: Element) => `${el.localName}${el.id ? `#${el.id}` : ''}${[...el.classList].map((c) => `.${c}`).join('')}${el.hasAttribute('data-a') ? `[data-a="${el.getAttribute('data-a')}"]` : ''}`

    // applies: one sheet, a custom property for each side of each pair. The first rule gives every
    // element and pseudo-element a value of its own for each, so none is read off a parent.
    const css: string[] = []
    const properties: string[] = []
    rows.forEach((row, n) => {
      properties.push(`--s${n}`, `--o${n}`)
      css.push(`${row.source}{--s${n}:1}`, `${row.shipped.join(', ')}{--o${n}:1}`)
      if (row.ends && row.was.end) {
        properties.push(`--hs${n}`, `--ho${n}`)
        css.push(`${row.was.head}{--hs${n}:1}`, `${row.now.map((x) => x.head).join(', ')}{--ho${n}:1}`)
      }
    })
    const sheet = document.createElement('style')
    sheet.textContent = `*, *::before, *::after{${properties.map((p) => `${p}:0`).join(';')}}\n${css.join('\n')}`
    document.head.append(sheet)
    const held = sheet.sheet?.cssRules.length ?? 0
    if (held !== css.length + 1) throw new Error(`selector-judge: the sheet of ${css.length + 1} rules holds ${held}: a selector kept alone is not kept beside the others`)
    const set = (style: CSSStyleDeclaration, property: string) => style.getPropertyValue(property).trim() === '1'
    const differs = rows.map(() => ({ written: 0, shipped: 0, on: [] as string[] }))
    const applying = new Set<number>()
    const applyingToPseudo = new Set<number>()
    for (const el of elements) {
      const own = getComputedStyle(el)
      let before: CSSStyleDeclaration | null = null
      let after: CSSStyleDeclaration | null = null
      rows.forEach((row, n) => {
        const d = differs[n]!
        const read = (style: CSSStyleDeclaration, s: string, o: string, where: string, pseudo: boolean) => {
          const written = set(style, s)
          const shipped = set(style, o)
          if (written) { d.written++; applying.add(n); if (pseudo) applyingToPseudo.add(n) }
          if (shipped) d.shipped++
          if (written !== shipped && d.on.length < 4) d.on.push(`${where}${named(el)} (${written ? 'as written only' : 'as shipped only'})`)
        }
        read(own, `--s${n}`, `--o${n}`, '', false)
        if (row.ends && row.was.end) read(own, `--hs${n}`, `--ho${n}`, `before ${row.was.end}: `, false)
        if (row.pseudo) {
          before ??= getComputedStyle(el, '::before')
          after ??= getComputedStyle(el, '::after')
          read(before, `--s${n}`, `--o${n}`, '::before of ', true)
          read(after, `--s${n}`, `--o${n}`, '::after of ', true)
        }
      })
    }
    sheet.remove()
    rows.forEach((row, n) => {
      const d = differs[n]!
      if (d.on.length) faults.push({ pair: row.pair, source: row.source, kind: 'applies', says: `applies ${d.written} time(s) as written and ${d.shipped} as shipped (${row.shipped.join(' , ')}): ${d.on.join('; ')}` })
    })
    // How much of what is shipped the document can tell apart: a selector that matches nothing in it is compared on nothing.
    let shipped = 0
    let shippedMatching = 0
    for (const row of rows) for (const x of row.now) {
      shipped++
      try { if (document.querySelector(x.head)) shippedMatching++ } catch { /* counted as not matching */ }
    }

    // weighs: by which of two rules wins on one probe element.
    const probe = document.createElement('i')
    probe.id = 'zq-w'
    document.body.append(probe)
    const weighedRows: Array<{ row: Row; shipped: string }> = []
    const scales: string[] = []
    for (const row of rows) {
      if (!row.ends) continue
      row.now.forEach((x, i) => {
        const n = weighedRows.length
        weighedRows.push({ row, shipped: row.shipped[i]! })
        scales.push(`:is(${row.was.head}, *)#zq-w{--zq-a${n}:was} :is(${x.head}, *)#zq-w{--zq-a${n}:now} :is(${x.head}, *)#zq-w{--zq-b${n}:now} :is(${row.was.head}, *)#zq-w{--zq-b${n}:was}`)
      })
    }
    const scale = document.createElement('style')
    scale.textContent = scales.join('\n')
    document.head.append(scale)
    const rules = [...(scale.sheet?.cssRules ?? [])] as CSSStyleRule[]
    if (rules.length !== weighedRows.length * 4) throw new Error(`selector-judge: the scale of ${weighedRows.length * 4} rules holds ${rules.length}`)
    // `:is()` forgives: a selector the engine did not take inside it weighs nothing there, and that pair is not weighed.
    const forgiven = new Set<number>()
    rules.forEach((rule, i) => { if (rule.selectorText.replace(/\s+/g, '') === ':is(*)#zq-w') forgiven.add(i >> 2) })
    const style = getComputedStyle(probe)
    let weighed = 0
    weighedRows.forEach(({ row, shipped }, n) => {
      if (forgiven.has(n)) { faults.push({ pair: row.pair, source: row.source, kind: 'not weighed', says: `this engine does not take ${row.was.head} or ${shipped} inside :is(), so the two are not weighed` }); return }
      weighed++
      const a = style.getPropertyValue(`--zq-a${n}`).trim()
      const b = style.getPropertyValue(`--zq-b${n}`).trim()
      if (a === 'now' && b === 'was') return
      const how = a === 'now' && b === 'now' ? 'weighs more than' : a === 'was' && b === 'was' ? 'weighs less than' : `read "${a}" and "${b}" against`
      faults.push({ pair: row.pair, source: row.source, kind: 'weighs', says: `${shipped} ${how} the source as this engine keeps it (${row.was.head})` })
    })
    scale.remove()
    probe.remove()
    box.remove()
    return { pairs: pairs.length, droppedAlike, compared: rows.length, applying: applying.size, applyingToPseudo: applyingToPseudo.size, shipped, shippedMatching, weighed, elements: elements.length, faults, ms: Math.round(performance.now() - started) }
  }, { pairs, end: PSEUDO_ELEMENT_END })
}
