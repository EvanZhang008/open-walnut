/**
 * Rules the browser tries on every element stay few (web/css-subject-keys.ts).
 *
 * 2026-12-16: with five long chats open, a history read that brought 4,800 to 9,600 new elements
 * styled them in one task, and for each of them the engine tried every rule filed under no key:
 * 459 selectors of the build whose subject named no id, class, attribute or tag (`.box > *`,
 * `.box :is(span, br)`, `.box ::selection`), none of them about a chat row.
 *
 * Three guards:
 *  - the build's rewrite (keySubject): a subject that is a list comes out as one selector per
 *    argument, each filed under a key (its own, wherever the weight allows), with the same
 *    specificity, and nothing else changed;
 *  - every style sheet of web/src, read as the build ships it (the rewrite applied while
 *    vite.config.ts applies it): the selectors whose subject still carries no key of its own
 *    are the ones in css-universal-subjects-baseline.json, file by file.
 *    A new one fails with its name; one that is gone fails until the baseline is lowered
 *    (`CSS_UNIVERSAL_RECORD=1 bun run test:focus tests/web/css-subject-keys.test.ts`), so the list
 *    only shrinks;
 *  - the build does apply the rewrite (vite.config.ts).
 *
 * And one for the rules on a highlight pseudo-element (`::selection`, `::highlight(x)`): none of a
 * linked style sheet stands under a selector (`.box ::selection`). 2026-12-17, the same page: one
 * such rule on code blocks made Blink resolve seven more styles for every element inside one, 3.54
 * styles for each new chat element where 1.18 remained with it out. The rules of highlights.css,
 * which are put in at run time, have their own guard (highlight-rules-guard.test.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { highlightRulePlace, keySubject, keySubjects, keyedSubjects, sheetSelectors, simplesOf, splitTop, subjectKey, subjectOf } from '../../web/css-subject-keys'
import { walk } from './css-scan'

const WEB = path.resolve(__dirname, '../../web')
const SRC = path.join(WEB, 'src')
const BASELINE = path.join(__dirname, 'css-universal-subjects-baseline.json')

/**
 * Selectors that stay universal on purpose, each with why. Everything else that is universal is
 * debt, listed in the baseline.
 */
const EXEMPT: Record<string, string> = {
  '*': 'the one box-sizing reset: it is meant for every element',
  '*::before': 'the box-sizing reset on generated boxes: no key can name every element that has one',
  '*::after': 'the box-sizing reset on generated boxes: no key can name every element that has one',
  '::selection': 'the one selection colour of the app, for text anywhere',
  '::-webkit-scrollbar': 'the thin scrollbar of every scroller (globals.css, Thin Scrollbars)',
  '::-webkit-scrollbar-track': 'the thin scrollbar of every scroller',
  '::-webkit-scrollbar-thumb': 'the thin scrollbar of every scroller',
  '::-webkit-scrollbar-thumb:hover': 'the thin scrollbar of every scroller',
  '::-webkit-scrollbar-corner': 'the thin scrollbar of every scroller',
  // A panel's layout variables stop at the rows of its chat and of its Threads view (styles/globals.css says why on
  // the rule; tests/web/panel-vars-stop-at-rows.test.ts finds the rule by its selector). The rule has to reach every
  // direct child of the row container, whatever its name: a child it missed would bring back the restyle of that
  // child's whole subtree each time a variable changes, and a list of names leaves that to whoever adds a child.
  '.session-history > *': 'a chat\'s rows take none of the panel\'s layout variables: every direct child, whatever its name',
  '.threads-only-view > *': 'the same for the rows of a Threads view',
  '.session-panel-body .session-history > *': 'the code head\'s cover is pinned on the same rows (styles/code-block.css)',
}
/** highlights.css is never linked: utils/highlight-rules.ts installs a family's rules while one of its names is registered (highlight-rules-guard.test.ts). */
const RUNTIME_SHEETS = new Set(['styles/highlights.css'])

/** Specificity as Selectors 4 counts it: [ids, classes, types]. */
function specificity(selector: string): [number, number, number] {
  const add = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const most = (list: string): [number, number, number] => splitTop(list, ',').map(specificity).reduce((m, s) => (s[0] * 1e6 + s[1] * 1e3 + s[2] > m[0] * 1e6 + m[1] * 1e3 + m[2] ? s : m), [0, 0, 0] as [number, number, number])
  let total: [number, number, number] = [0, 0, 0]
  let rest = selector.trim()
  while (rest) {
    const compound = subjectOf(rest)
    for (const s of simplesOf(compound)) {
      if (s.kind === 'id') total = add(total, [1, 0, 0])
      else if (s.kind === 'class' || s.kind === 'attr') total = add(total, [0, 1, 0])
      else if (s.kind === 'tag' || s.kind === 'pseudo-element') total = add(total, [0, 0, 1])
      else if (s.name === 'where') continue
      else if (s.arg !== undefined && ['is', 'not', 'has', 'matches', '-webkit-any'].includes(s.name)) total = add(total, most(s.arg))
      else if (s.arg !== undefined && /^nth-(last-)?child$/.test(s.name) && / of /.test(s.arg)) total = add(total, add([0, 1, 0], most(s.arg.slice(s.arg.indexOf(' of ') + 4))))
      else total = add(total, [0, 1, 0])
    }
    rest = rest.slice(0, rest.length - compound.length).replace(/[\s>+~|]+$/, '')
  }
  return total
}

describe('subjectKey: where an engine files a rule', () => {
  const bucket = (s: string) => subjectKey(s).blinkBucket
  it('files by the id, class, attribute or tag of the rightmost compound', () => {
    expect(bucket('.a .b')).toBe('class')
    expect(bucket('.a > #b:hover')).toBe('id')
    expect(bucket('.a [data-x="1"]')).toBe('attr')
    expect(bucket('.a + span::before')).toBe('tag')
    expect(subjectKey('.a + span::before').tagOnly).toBe('span')
    expect(bucket('.a .b::-webkit-scrollbar')).toBe('class')
  })
  it('files a subject with none of those under universal', () => {
    for (const s of ['.a > *', '.a :is(span, br)', '.a ::selection', '.a > :first-child', '.a > :not(.b)', ':where(:has(> .x))', '::highlight(mark)', '*::before', '[data-a] ~ *', '.a :where(.b, .c)']) {
      expect(bucket(s), s).toBe('universal')
      expect(subjectKey(s).keyed, s).toBe(false)
    }
  })
  it('looks inside an :is() or :where() with one argument as Blink does, and knows the pseudo-class buckets', () => {
    expect(bucket('.a :where(.b)')).toBe('class')
    expect(bucket('.a :is(.x .b)')).toBe('class')
    expect(bucket(':where(.a) > .b')).toBe('class')
    expect(bucket(':root')).toBe('pseudo')
    expect(bucket('.a :focus-visible')).toBe('pseudo')
    expect(subjectKey('.a :where(.b)').keyed).toBe(false)
  })
  it('files by the subject\'s own simple selectors for an engine that does not look inside', () => {
    const own = (s: string) => subjectKey(s).ownBucket
    expect(own('.a :where(.b)')).toBe('universal')
    expect(own('.a :is(.x .b)')).toBe('universal')
    expect(own('.a .b:where(.x .b)')).toBe('class')
    expect(own('.a button:is(*, ._)')).toBe('tag')
    expect(own(':root:not(.a)')).toBe('pseudo')
    expect(own('.a > *')).toBe('universal')
  })
  it('reads the subject past strings, escapes and nested parentheses', () => {
    expect(subjectOf('.a[title="x > y"] > .b\\:c')).toBe('.b\\:c')
    expect(subjectOf('.a:not(.b > .c, :is(.d, .e)) ~ :nth-child(2n + 1)')).toBe(':nth-child(2n + 1)')
    expect(bucket('.a\\:b > c')).toBe('tag')
  })
})

describe('sheetSelectors', () => {
  it('reads style rules through conditional at-rules and skips keyframes, fonts and statements', () => {
    const css = '@charset "utf-8";@import url(x.css);/* c */ .a,.b>*{color:red} @media (max-width:1px){ .c :is(a,b){x:y} @supports (x:y){ d{e:f} } } @keyframes k{from{a:b}to{c:d}} @font-face{font-family:x} .q{content:"}{"} @layer a,b; @layer a{ .l>*{x:y} }'
    expect(sheetSelectors(css).map((s) => [s.selector, s.at.join(' | ')])).toEqual([
      ['.a', ''], ['.b>*', ''], ['.c :is(a,b)', '@media (max-width:1px)'], ['d', '@media (max-width:1px) | @supports (x:y)'], ['.q', ''], ['.l>*', '@layer a'],
    ])
  })
  it('refuses a nested rule instead of misreading it', () => {
    expect(() => sheetSelectors('.a { color: red; .b { color: blue } }')).toThrow(/nested/)
  })
})

describe('keySubject: a list subject written out per argument', () => {
  it('writes plain arguments of one weight straight into the subject', () => {
    expect(keySubject('.fv-pdf-text :is(span, br)')).toEqual(['.fv-pdf-text span', '.fv-pdf-text br'])
    expect(keySubject('html :is(.m, .o) :is(.a, .b)')).toEqual(['html :is(.m, .o) .a', 'html :is(.m, .o) .b'])
    expect(keySubject(':is(.a, .b)::after')).toEqual(['.a::after', '.b::after'])
    expect(keySubject('.t :is(th, td):first-child')).toEqual(['.t th:first-child', '.t td:first-child'])
    expect(keySubject('.a *:is(.b, .c)')).toEqual(['.a .b', '.a .c'])
    expect(keySubject('.a :not(.z):is(.b, .c)::before')).toEqual(['.a .b:not(.z)::before', '.a .c:not(.z)::before'])
    expect(keySubject('.a :is(.b)')).toEqual(['.a .b'])
  })
  it('makes up the weight of a lighter argument with :is(*, P), which matches every element', () => {
    expect(keySubject('.a :is(a[href], button, [role=button])')).toEqual(['.a a[href]', '.a button:is(*, ._)', '.a [role=button]:is(*, _)'])
    // The heaviest is `#w .v` (an id and a class): `.x` takes an id's weight, `.y.z` has a class too many to stand.
    expect(keySubject('.a :is(.x, .y.z, #w .v)')).toEqual(['.a .x:is(*, #_)', '.a :where(.y.z):is(.x, .y.z, #w .v)', '.a .v:where(#w .v):is(*, #_)'])
    expect(keySubject('.a :is(.x .b:hover, .c.d)')).toEqual(['.a .b:where(.x .b:hover):is(*, ._._)', '.a .c.d:is(*, ._)'])
  })
  it('puts the key of an argument that is not a plain compound before the argument in :where()', () => {
    expect(keySubject(':is(.p .q, .r .s):disabled')).toEqual(['.q:where(.p .q):is(*, ._):disabled', '.s:where(.r .s):is(*, ._):disabled'])
    expect(keySubject('.p :is(input:not([type=hidden]), textarea)')).toEqual(['.p input:where(input:not([type=hidden])):is(*, ._)', '.p textarea:is(*, ._)'])
    expect(keySubject('.a :is(.p .q)')).toEqual(['.a .q:where(.p .q):is(*, ._)'])
  })
  it('keeps the list beside an argument whose own weight the list\'s cannot hold (a tag beside a class)', () => {
    expect(keySubject('.x :is(button, .k):hover')).toEqual(['.x :where(button):is(button, .k):hover', '.x .k:hover'])
    expect(keySubject('.a :is(.x, #y)')).toEqual(['.a :where(.x):is(.x, #y)', '.a #y'])
  })
  it('keeps the list beside every argument when an engine may not read one of them', () => {
    expect(keySubject('.a :is(.b:has(.c), .d)')).toEqual(['.a :where(.b:has(.c)):is(.b:has(.c), .d)', '.a :where(.d):is(.b:has(.c), .d)'])
    expect(keySubject('.a :is(.b:focus-visible, .c)')).toEqual(['.a :where(.b:focus-visible):is(.b:focus-visible, .c)', '.a :where(.c):is(.b:focus-visible, .c)'])
  })
  it('reads a selector the same however its lines are broken', () => {
    expect(keySubject(':is(.a,\n  .b)\n  > :is(.c, .d)')).toEqual([':is(.a, .b) > .c', ':is(.a, .b) > .d'])
    expect(keySubject('.a\n  > *')).toEqual(['.a\n  > *'])
  })
  it('splits :where() as :where()', () => {
    expect(keySubject(':where(input.s, select.s, .i:not(textarea))')).toEqual([':where(input.s)', ':where(select.s)', ':where(.i:not(textarea))'])
  })
  it('leaves alone what has a key already and what it cannot key', () => {
    for (const s of ['.k', '.a .b:is(.c, .d)', '.a > *', '.a :is(.b, :hover)', ':is(.a, .b) > *', '.a ::selection', ':root:is(.a, .b)', '.a :where(.b)', '.a :where(.b):is(.b, c)']) expect(keySubject(s), s).toEqual([s])
  })
  it('rewrites a rule\'s list in place and returns the same string when nothing changes', () => {
    expect(keySubjects('.a,\n  .b :is(.c, .d),\n .e > *')).toBe('.a, .b .c, .b .d, .e > *')
    const same = '.a,\n  .b > *'
    expect(keySubjects(same)).toBe(same)
  })
  it('is a PostCSS plugin that skips keyframes', () => {
    const plugin = keyedSubjects()
    const rule = { selector: '.a :is(b, i)', parent: { type: 'root' } }
    plugin.Rule(rule)
    expect(rule.selector).toBe('.a b, .a i')
    const frame = { selector: 'from', parent: { type: 'atrule', name: '-webkit-keyframes' } }
    plugin.Rule(frame)
    expect(frame.selector).toBe('from')
  })
})

/** The build takes list subjects apart only while vite.config.ts hands its style sheets to keyedSubjects. */
const BUILD_REWRITES = /css:\s*\{\s*postcss:\s*\{\s*plugins:\s*\[keyedSubjects\(\)/.test(fs.readFileSync(path.join(WEB, 'vite.config.ts'), 'utf8'))

interface Shipped { file: string; source: string; selector: string }
/**
 * Every selector of web/src's style sheets with the selector it was written as: `rewrite` as the
 * rewrite makes it, else as written.
 */
function shipped(rewrite: boolean): Shipped[] {
  const out: Shipped[] = []
  for (const file of walk(SRC, ['.css']).sort()) {
    const rel = path.relative(SRC, file)
    for (const s of sheetSelectors(fs.readFileSync(file, 'utf8'))) for (const selector of rewrite ? keySubject(s.selector) : [s.selector.trim()]) out.push({ file: rel, source: s.selector.trim(), selector })
  }
  return out
}

describe('the build\'s rewrite, on every style sheet of web/src', () => {
  const all = shipped(true)
  const rewritten = all.filter((s) => s.selector !== s.source)

  it('finds list subjects to rewrite', () => {
    expect(rewritten.length).toBeGreaterThan(300)
  })
  it('gives every selector it writes a key, and the specificity of the selector it came from', () => {
    const wrong = rewritten.filter((s) => subjectKey(s.selector).blinkBucket === 'universal' || specificity(s.selector).join() !== specificity(s.source).join())
    expect(wrong.map((s) => `${s.file}: ${s.source} -> ${s.selector}`)).toEqual([])
  })
  it('writes the key into the subject itself, but for the two forms whose weight leaves it no room', () => {
    // A zero-weight `:where(list)`, and a tag beside a heavier class: filed by the engines that look inside `:where()`.
    const inside = rewritten.filter((s) => subjectKey(s.selector).ownBucket === 'universal')
    expect(inside.filter((s) => !/:where\(/.test(subjectKey(s.selector).subject)).map((s) => s.selector)).toEqual([])
    expect(inside.length).toBeLessThan(rewritten.length / 10)
  })
  it('changes nothing on a second pass', () => {
    expect(rewritten.filter((s) => keySubject(s.selector).join() !== s.selector).map((s) => s.selector)).toEqual([])
  })
  it('is applied by the build', () => {
    expect(BUILD_REWRITES, 'web/vite.config.ts: css: { postcss: { plugins: [keyedSubjects(), ...] } }').toBe(true)
  })
})

describe('selectors the browser tries on every element', () => {
  // As the build ships them: a build that does not rewrite ships every list subject as written.
  const universal = shipped(BUILD_REWRITES).filter((s) => !RUNTIME_SHEETS.has(s.file) && subjectKey(s.selector).ownBucket === 'universal')
  const debt: Record<string, string[]> = {}
  for (const s of universal) if (!(s.selector in EXEMPT)) (debt[s.file] ??= []).push(s.selector)
  for (const list of Object.values(debt)) list.sort()

  if (process.env.CSS_UNIVERSAL_RECORD === '1') {
    fs.writeFileSync(BASELINE, JSON.stringify(Object.fromEntries(Object.entries(debt).sort(([a], [b]) => a.localeCompare(b))), null, 2) + '\n')
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Record<string, string[]>

  it('gains none: a new rule names its subject by a class, a tag or an attribute', () => {
    const added: string[] = []
    for (const [file, list] of Object.entries(debt)) {
      const known = [...(baseline[file] ?? [])]
      for (const selector of list) {
        const at = known.indexOf(selector)
        if (at >= 0) known.splice(at, 1)
        else added.push(`${file}: ${selector}`)
      }
    }
    expect(added, 'these selectors are tried on EVERY element the page styles (their subject has no id, class, attribute or tag). Name the elements: `.box > .box-item` in place of `.box > *`, `.box span` in place of `.box :not(.x)`. See web/css-subject-keys.ts').toEqual([])
  })

  it('keeps no entry for a selector that is gone: the baseline only shrinks', () => {
    const gone: string[] = []
    for (const [file, list] of Object.entries(baseline)) {
      const now = [...(debt[file] ?? [])]
      for (const selector of list) {
        const at = now.indexOf(selector)
        if (at >= 0) now.splice(at, 1)
        else gone.push(`${file}: ${selector}`)
      }
    }
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_UNIVERSAL_RECORD=1 bun run test:focus tests/web/css-subject-keys.test.ts').toEqual([])
  })

  it('exempts only selectors that exist', () => {
    const used = new Set(universal.map((s) => s.selector))
    expect(Object.keys(EXEMPT).filter((s) => !used.has(s))).toEqual([])
  })

  it('holds the count the baseline says', () => {
    const count = Object.values(baseline).reduce((n, l) => n + l.length, 0)
    expect(Object.values(debt).reduce((n, l) => n + l.length, 0)).toBe(count)
  })
})

describe('highlightRulePlace: where a rule on a highlight pseudo-element stands', () => {
  it('knows the pseudo-element alone, the only form Blink keeps one style per subtree for', () => {
    for (const s of ['::selection', '*::selection', '::highlight(thread-mark-28)', ' *::highlight(a) ', '::target-text', '::search-text']) expect(highlightRulePlace(s), s).toBe('alone')
  })
  it('knows one on a subject with a key of its own', () => {
    for (const s of ['.chip::selection', 'pre::selection', '.a b.c::selection', '[data-x]::highlight(a)', '#i::selection', '.a > .b:hover::selection']) expect(highlightRulePlace(s), s).toBe('on')
  })
  it('knows one under a selector: the subject has no key and the pseudo-element is not alone', () => {
    for (const s of ['.box ::selection', '.box *::selection', '.box > ::selection', '.box ~ *::highlight(a)', ':not(.a)::selection', ':focus::selection', '[data-theme="dark"] ::highlight(a)', ':root:not([data-theme]) ::highlight(a)']) expect(highlightRulePlace(s), s).toBe('under')
  })
  it('says nothing of any other rule', () => {
    for (const s of ['.a', '*', '.a::before', '.a ::placeholder', '.a::marker', '.selection', '.a::-webkit-scrollbar', '::-moz-selection']) expect(highlightRulePlace(s), s).toBeNull()
  })
})

describe('rules on a highlight pseudo-element, in the linked style sheets of web/src', () => {
  const rules = shipped(false).filter((s) => !RUNTIME_SHEETS.has(s.file)).map((s) => ({ ...s, place: highlightRulePlace(s.selector) })).filter((s) => s.place)

  it('finds the selection rules', () => {
    expect(rules.map((r) => r.selector)).toContain('::selection')
    expect(rules.length).toBeGreaterThan(2)
  })
  it('has none under a selector', () => {
    // No list of exceptions: a place with a selection colour of its own sets --selection-wash on
    // its element and the one `::selection` rule paints it (styles/globals.css).
    expect(rules.filter((r) => r.place === 'under').map((r) => `${r.file}: ${r.selector}`), 'a highlight rule under a selector (`X ::selection`) makes the browser resolve EVERY highlight style again (::selection and each ::highlight name with a rule) for every element it matches and for their children, on every style recalc. Write the pseudo-element alone and carry what differs in a custom property set on X (`--selection-wash`, styles/globals.css), or hang the rule on a class of the few elements it is for (`.chip::selection`). See web/css-subject-keys.ts highlightRulePlace').toEqual([])
  })
  it('reads the selection colour of a code block and of a PDF text layer from --selection-wash', () => {
    const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(read('styles/globals.css')).toMatch(/(?:^|\})\s*::selection\s*\{\s*background:\s*var\(--selection-wash,\s*color-mix\(in srgb, var\(--accent\) 28%, transparent\)\);\s*\}/)
    expect(read('styles/code-block.css')).toMatch(/\.md-code pre\s*\{\s*--selection-wash:\s*rgba\(56, 139, 253, 0\.45\);\s*\}/)
    expect(read('styles/pdf-preview.css')).toMatch(/\.fv-pdf-text :is\(span, br\)\s*\{[^}]*--selection-wash:\s*#4080ff55;[^}]*\}/)
  })
})
