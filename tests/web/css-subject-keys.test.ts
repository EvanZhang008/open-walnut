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
 *    specificity, and nothing else changed. A selector it did not read whole comes back as
 *    written, and what it writes is judged by a parser that is not its own (esbuild's, the one
 *    that minifies the build): where the selector it was given parses, each one it wrote parses.
 *    The engines themselves are asked in tests/e2e/browser/new-row-rule-attempts.spec.ts
 *    (CSS.supports for every selector written, and its weight against its source's);
 *  - every style sheet of web/src, read as the build ships it (the rewrite applied while
 *    vite.config.ts applies it): the selectors whose subject still carries no key of its own
 *    are the ones in css-universal-subjects-baseline.json, file by file.
 *    A new one fails with its name; one that is gone fails until the baseline is lowered
 *    (`CSS_UNIVERSAL_RECORD=1 bun run test:focus tests/web/css-subject-keys.test.ts`), so the list
 *    only shrinks: that run takes entries out and puts none in (see `recorded`);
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
import { transform } from 'esbuild'
import { ENGINE_PSEUDO_CLASSES, ENGINE_PSEUDO_ELEMENTS, MAX_LIST_WRITTEN_AGAIN, READER_FORMS, declaresNamespace, formsRead, highlightRulePlace, keySubject, keySubjects, keyedSubjects, keyedSubjectsReach, readsWhole, sheetSelectors, simplesOf, specificityOf, subjectKey, subjectOf } from '../../web/css-subject-keys'
import { walk } from './css-scan'
import { BUILD_REWRITES, RUNTIME_SHEETS, recorded, shipped, without, type Debt } from './css-subject-debt'
import { FORMS, generated } from './css-subject-forms'

const WEB = path.resolve(__dirname, '../../web')
const SRC = path.join(WEB, 'src')
const BASELINE = path.join(__dirname, 'css-universal-subjects-baseline.json')

/**
 * Selectors that stay universal on purpose: the sheet each stands in, how many times, and why.
 * The same text in another sheet, or once more in this one, is debt like any other: a second
 * `* { ... }` is tried on every element too. Everything else that is universal is debt, listed in
 * the baseline.
 */
const EXEMPT: Record<string, Record<string, { times: number; why: string }>> = {
  'styles/globals.css': {
    '*': { times: 1, why: 'the one box-sizing reset: it is meant for every element' },
    '*::before': { times: 1, why: 'the box-sizing reset on generated boxes: no key can name every element that has one' },
    '*::after': { times: 1, why: 'the box-sizing reset on generated boxes: no key can name every element that has one' },
    '::selection': { times: 1, why: 'the one selection colour of the app, for text anywhere' },
    '::-webkit-scrollbar': { times: 1, why: 'the thin scrollbar of every scroller (globals.css, Thin Scrollbars)' },
    '::-webkit-scrollbar-track': { times: 1, why: 'the thin scrollbar of every scroller' },
    '::-webkit-scrollbar-thumb': { times: 1, why: 'the thin scrollbar of every scroller' },
    '::-webkit-scrollbar-thumb:hover': { times: 1, why: 'the thin scrollbar of every scroller' },
    '::-webkit-scrollbar-corner': { times: 1, why: 'the thin scrollbar of every scroller' },
    // A panel's layout variables stop at the rows of its chat and of its Threads view (styles/globals.css says why on
    // the rule; tests/web/panel-vars-stop-at-rows.test.ts finds the rule by its selector). The rule has to reach every
    // direct child of the row container, whatever its name: a child it missed would bring back the restyle of that
    // child's whole subtree each time a variable changes, and a list of names leaves that to whoever adds a child.
    '.session-history > *': { times: 1, why: 'a chat\'s rows take none of the panel\'s layout variables: every direct child, whatever its name' },
    '.threads-only-view > *': { times: 1, why: 'the same for the rows of a Threads view' },
  },
  'styles/code-block.css': {
    '.session-panel-body .session-history > *': { times: 1, why: 'the code head\'s cover is pinned on the same rows of a chat: every direct child, whatever its name' },
  },
  // On a phone, while the card that says voice is on is up, nothing right under a cover (a dialog's scrim, a viewer) is
  // taller than the room left under the card's row: a panel that was would put its title and its close key under the
  // card, where a microphone is open (styles/overlay-family.css says why on the rule). A list of names leaves that to
  // whoever adds a dialog; the rule stands in the phone's media query, under a `:has()` that holds only while the card is up.
  'styles/overlay-family.css': {
    'html body:where(:has(> .corner-stack.keeps-voice > .corner-slot-voice)) :is(.wn-scrim, .wn-cover) > *': { times: 1, why: 'the room left under the voice card\'s row caps what stands right under a cover: every direct child, whatever its name' },
  },
}

/**
 * A selector's own parse by esbuild (the build's CSS minifier), which shares nothing with
 * web/css-subject-keys.ts: the 1-based numbers of the lines of `selectors` it warns about. It
 * knows a type selector that is no identifier (`0`) and a namespace bar out of place (`.a|*`);
 * it does not know whether a namespace prefix was declared (`[foo|bar]`): only a browser does,
 * and the browser spec asks both.
 */
async function unparsed(selectors: string[]): Promise<string[]> {
  const css = selectors.map((sel) => `${sel.replace(/\s+/g, ' ')} { color: red }`).join('\n')
  const { warnings } = await transform(css, { loader: 'css', logLevel: 'silent' })
  return [...new Set(warnings.map((w) => selectors[(w.location?.line ?? 0) - 1] ?? `(no line) ${w.text}`))]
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
  it('refuses @scope instead of reading its rules as bare ones', () => {
    // Read through, `*` here would pass for the exempt reset and `::selection` for the pseudo-element alone.
    expect(() => sheetSelectors('@scope (.md-code) { * { min-width: 0 } }')).toThrow(/@scope/)
    expect(() => sheetSelectors('@media (min-width: 1px) { @scope (.md-code pre) to (.x) { ::selection { background: red } } }')).toThrow(/@scope/)
    expect(sheetSelectors('.scope { color: red } /* @scope (.a) { * {} } */').map((r) => r.selector)).toEqual(['.scope'])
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
})

describe('keySubject: a selector it did not read whole comes back as written', () => {
  const untouched = (inputs: string[]) => { for (const s of inputs) { expect(keySubject(s), s).toEqual([s]); expect(readsWhole(s), s).toBe(false) } }

  // 2026-12-17, a review: each of these three came out as a selector no engine parses, and a list
  // with one such selector in it loses its whole rule. No sheet of web/src held one.
  it('leaves a hex escape alone: its closing space is no combinator', () => {
    // Was `.x 0:where(.\31 0):is(*, ._)`, `.x .b:is(*, _)`.
    untouched(['.x :is(.\\31 0, .b)'])
    untouched(['.a :is(.b\\:c, .d)', '.a\\:b :is(.c, .d)', '.a :is(.b, .c)\\:d', '.a :is([title="a\\"b"], .c)', '.\\31 0 :is(.b, .c)'])
  })
  it('leaves a namespace prefix before the list alone', () => {
    // Were `.a|*`, `.b|*` and `.ans|*`, `.bns|*`.
    untouched(['*|*:is(.a,.b)', 'ns|*:is(.a,.b)', '.x *|*:is(.a, .b)', '.x |*:is(.a,.b)', 'ns|*:is(.a, .b)'])
  })
  it('leaves a namespace prefix in an attribute alone: only inside :is() is a prefix nobody declared forgiven', () => {
    // Was `.x [foo|bar]`, `.x .b`.
    untouched(['.x :is([foo|bar], .b)'])
    // Any bar: the dash-match operator and one inside a string are not worth telling apart.
    untouched(['.a :is([lang|=en], .b)', '.a :is([title="a|b"], .c)', '.a || :is(.b, .c)'])
  })
  it('leaves a selector that does not end where its brackets say alone', () => {
    untouched(['.a :is(.b, [x)', '.a :is(.b, .c', '.a :is(.b, .c))', '.a :is(.b,, .c)', '.a :is()', '.a :is(.b, [x=])', '.a :is(.b, [x="y)'])
  })
  it('leaves alone what the strict reader has no grammar for', () => {
    untouched([
      '&:is(.a, .b)', '.a :is(&, .b)', // the nesting selector
      '.a :is(.b, .c):host(.d)', '.a :is(.b, .c):-webkit-any(.d)', '.a :is(.b, .c):unknown-fn(x)', // a functional pseudo-class it does not know
      '.a :is(.b, 5x)', '.a :is(.b, .5x)', '.a :is(.b, #5)', '.a :is([data-n=1], .b)', // not identifiers
      '.a :is(.b, .c):nth-child(2n of)', '.a :is(.b, .c):nth-of-type(2 of .d)', '.a :is(.b, .c):nth-child(n2)',
    ])
  })
  // 2026-12-17, a second review: in two places the reader took more than an engine does, and what the
  // rewrite wrote meant something else than the rule it came from. No sheet of web/src held either.
  it('leaves alone a list that follows a pseudo-element, and anything else after one: a pseudo-element ends its selector', () => {
    // `.x ::before:is(.a, .b)` matches nothing in an engine (the list is forgiven away); it was written `.x .a::before`.
    untouched([
      '.x ::before:is(.a, .b)', '.x :before:is(.a, .b)', '.x ::after:is(.a, .b)', '.x ::first-line:is(.a,.b)', '.x ::marker:is(.a,.b)', '.x ::selection:is(.a, .b)',
      '.x :is(.a, .b)::before:hover', '.x :is(.a, .b)::selection:window-inactive', '.x :is(.a, .b):after:not(.c)', '.x :is(.a, .b)::before > .c',
      '.x :is(.a::before, .b)', '.x :is(.a, .b):not(::before)', '.x :is(.a, .b):has(::before)', '.x :is(.a, .b)::slotted(.c::before)',
    ])
    expect(keySubject('.x :is(.a, .b)::before')).toEqual(['.x .a::before', '.x .b::before'])
    expect(keySubject('.x :is(.a, .b):after')).toEqual(['.x .a:after', '.x .b:after'])
  })
  it('leaves alone an :nth-*() formula spelled with a space inside or a capital: `+ 5` is no formula to an engine', () => {
    // An engine drops `li:nth-child(+ 5)` from the list, so the rule weighed what `.b` weighs; it was written with the weight of `li`.
    untouched([
      '.x :is(li:nth-child(+ 5), .b)', '.x :is(.a:nth-child(+ n), .b)', '.x :is(.a:nth-child( + 5 ), .b)', '.x :is(.a:nth-child(- n + 3), .b)',
      '.x :is(.a:nth-child(2n + 1), .b)', '.x :is(.a:nth-child(2n+ 1), .b)', '.x :is(.a:nth-child(2n +1), .b)', '.x :is(.a:nth-child(ODD), .b)',
      '.x :is(.a, .b):nth-child(2N+1)', '.x :is(.a, .b):nth-child(2n+1 OF .c)', '.x :is(.a, .b):nth-child(2n+)', '.x :is(.a, .b):nth-child(n2)',
    ])
    expect(keySubject('.x :is(.a:nth-child(2n+1), .b)')).toEqual(['.x .a:where(.a:nth-child(2n+1)):is(*, ._)', '.x .b:is(*, ._)'])
    for (const formula of ['odd', ' even ', '5', '+5', '-5', 'n', '-n', '2n', '-n+3', '2n-1', ' 2n+1 ']) expect(keySubject(`.x :is(.a:nth-child(${formula}), .b)`).length, formula).toBe(2)
  })
  // The same review, after the engines judged every form: a rule the engine drops whole is not the rewrite's to touch.
  it('leaves alone a selector an engine drops whole: outside :is() and :where() nothing forgives a name it does not know', () => {
    untouched([
      '.x :is(.a, .b):unknown-thing', '.a:unknown-thing :is(.b, .c)', '.x :unknown-thing:is(.a, .b)', '.x :is(.a, .b):-webkit-autofill',
      '.x :is(.a, .b):not(:unknown-thing)', '.x :is(.a, .b):has(.c:unknown-thing)', '.x :is(.a, .b):nth-child(2 of :unknown-thing)',
      '.x :is(.a, .b)::unknown-thing', '.x :is(.a, .b)::-moz-focus-inner', '.x :is(.a, .b)::backdrop',
      '.a:lang("en") :is(.b, .c)', '.a:lang(en, fr) :is(.b, .c)', '.x :is(.a, .b):lang("en")',
      '[data-a="b" s] :is(.a, .b)', '.x :is(.a, .b)[data-a=b S]', '.x :is([data-a="b" s], .b)',
    ])
    // Inside the list the engine forgives the argument away or keeps it: the list stays whole beside each argument.
    expect(keySubject('.x :is(.a:unknown-thing, .b)')).toEqual(['.x :where(.a:unknown-thing):is(.a:unknown-thing, .b)', '.x :where(.b):is(.a:unknown-thing, .b)'])
    expect(keySubject('.x :is(.a:not(:unknown-thing), .b)')).toEqual(['.x :where(.a:not(:unknown-thing)):is(.a:not(:unknown-thing), .b)', '.x :where(.b):is(.a:not(:unknown-thing), .b)'])
    // A name every engine knows stands where it was written.
    expect(keySubject('.a:focus-visible :is(.b, .c)')).toEqual(['.a:focus-visible .b', '.a:focus-visible .c'])
    expect(keySubject('.x :is(.a, .b)::-webkit-scrollbar-thumb')).toEqual(['.x .a::-webkit-scrollbar-thumb', '.x .b::-webkit-scrollbar-thumb'])
    for (const name of ENGINE_PSEUDO_CLASSES) expect(keySubject(`.a:${name} :is(.b, .c)`), name).toEqual([`.a:${name} .b`, `.a:${name} .c`])
    for (const name of ENGINE_PSEUDO_ELEMENTS) expect(keySubject(`.x :is(.a, .b)::${name}`).length, name).toBe(2)
  })
  it('leaves alone a list that would be written again too many times over', () => {
    // A tag beside a class takes the second form, the whole list beside it: 400 of them write the list 400 times.
    const tags = Array.from({ length: 400 }, (_, i) => `t${i}`)
    const long = `.x :is(.k, ${tags.join(', ')})`
    expect(tags.length * long.length).toBeGreaterThan(MAX_LIST_WRITTEN_AGAIN)
    expect(keySubject(long)).toEqual([long])
    expect(keySubject('.x :is(.k, t1, t2)')).toEqual(['.x .k', '.x :where(t1):is(.k, t1, t2)', '.x :where(t2):is(.k, t1, t2)'])
  })
  it('keeps :link and :visited inside the list: what an engine lets a page learn of a visited link was not read', () => {
    expect(keySubject('.x :is(a:visited, .b)')).toEqual(['.x :where(a:visited):is(a:visited, .b)', '.x :where(.b):is(a:visited, .b)'])
    expect(keySubject('.x :is(a:link, .b)')).toEqual(['.x :where(a:link):is(a:link, .b)', '.x :where(.b):is(a:link, .b)'])
  })
  it('reads whole the forms it takes apart and the forms it writes', () => {
    for (const s of [
      '.a :is(.b, .c)', '.a :IS( .b , .c )', '.a\n  > :is(.b,\n .c)::after', '.t :is(th, td):nth-child(2n+1 of .d)', '.a :is(.b, .c):nth-child( odd )', '.a :is(.b, .c):lang(en)',
      '.a :is(.b, .c)::highlight(x)', '.a :is(.b, .c):has(> .d, + .e)', '.a :is([type=text i], [data-n="1 > 2"])', '.a ~ :is(.b, .c) + [x] :is(#i, a.b)::selection',
      '.a button:is(*, ._)', '.a .b:where(.x .b:hover):is(*, _ _#_._._)', '.a :where(.y.z):is(.x, .y.z, #w .v)', '--x :is(.a, .b)', '.-a :is(.b, .c)',
    ]) expect(readsWhole(s), s).toBe(true)
  })
  it('writes nothing it does not read whole itself', () => {
    for (const s of ['.a :is(.b, .c)', '.a :is(a[href], button, [role=button])', '.a :is(.x, .y.z, #w .v)', ':is(.p .q, .r .s):disabled', '.x :is(button, .k):hover', '.a :is(.b:has(.c), .d)', ':where(input.s, select.s, .i:not(textarea))']) {
      const out = keySubject(s)
      expect(out.length, s).toBeGreaterThan(1)
      for (const o of out) expect(readsWhole(o), `${s} -> ${o}`).toBe(true)
    }
  })
})

describe('keyedSubjects: the PostCSS plugin', () => {
  const UNDER = '/repo/web/src'
  const plugin = keyedSubjects({ under: UNDER })
  const root = (...nodes: Array<{ type: string; name?: string }>) => ({ type: 'root', nodes })
  const rule = (file: string | undefined, parent: object = root()) => ({ selector: '.a :is(b, i)', parent, ...(file ? { source: { input: { file } } } : {}) })
  const after = (r: ReturnType<typeof rule>) => { plugin.Rule(r); return r.selector }

  it('finds a sheet under its directory by either name when the directory is reached through a link, and fails a build that found none', () => {
    const file = '/disk/repo/web/src/styles/a.css'
    const sheet = () => ({ selector: '.a :is(b, i)', parent: root(), source: { input: { file } } })
    // Vite hands PostCSS the real path; `under` came through a link.
    const linked = keyedSubjects({ under: '/link/web/src', real: (p) => p.replace(/^\/link\//, '/disk/repo/') })
    const found = sheet()
    linked.Rule(found)
    linked.Rule(sheet())
    expect(found.selector).toBe('.a b, .a i')
    expect(linked.sheets()).toBe(1)
    expect(() => keyedSubjectsReach(linked, 'web/src').buildEnd()).not.toThrow()
    // With no real path given the sheet is not found: nothing is rewritten, and the build's own check says so.
    const blind = keyedSubjects({ under: '/link/web/src' })
    const missed = sheet()
    blind.Rule(missed)
    expect(missed.selector).toBe('.a :is(b, i)')
    expect(blind.sheets()).toBe(0)
    expect(() => keyedSubjectsReach(blind, 'web/src').buildEnd()).toThrow(/no style sheet under web\/src/)
    // A build that failed already keeps its own error.
    expect(() => keyedSubjectsReach(blind, 'web/src').buildEnd(new Error('the build\'s own'))).not.toThrow()
    // A path the file system cannot name (a virtual module) is taken as written.
    const throws = keyedSubjects({ under: '/repo/web/src', real: () => { throw new Error('ENOENT') } })
    const virtual = { selector: '.a :is(b, i)', parent: root(), source: { input: { file: '/repo/web/src/styles/a.css' } } }
    throws.Rule(virtual)
    expect(virtual.selector).toBe('.a b, .a i')
  })
  it('takes apart the list subjects of a sheet under its directory', () => {
    expect(after(rule('/repo/web/src/styles/a.css'))).toBe('.a b, .a i')
    expect(after(rule('/repo/web/src/styles/a.css?inline'))).toBe('.a b, .a i')
    expect(keyedSubjects({ under: 'C:\\repo\\web\\src\\' }).Rule).toBeTypeOf('function')
    const windows = { selector: '.a :is(b, i)', parent: root(), source: { input: { file: 'C:\\repo\\web\\src\\styles\\a.css' } } }
    keyedSubjects({ under: 'C:\\repo\\web\\src' }).Rule(windows)
    expect(windows.selector).toBe('.a b, .a i')
  })
  it('leaves a sheet from anywhere else as written: a package, index.html, a rule with no file', () => {
    for (const file of ['/repo/node_modules/@xterm/xterm/css/xterm.css', '/repo/web/node_modules/x/y.css', '/repo/web/index.html?html-proxy&inline-css&index=0.css', '/repo/web/src-other/a.css', '/repo/web/srcs.css', undefined]) {
      expect(after(rule(file)), String(file)).toBe('.a :is(b, i)')
    }
  })
  it('leaves keyframe selectors alone', () => {
    const frame = { selector: 'from', parent: { type: 'atrule', name: '-webkit-keyframes', parent: root() }, source: { input: { file: '/repo/web/src/a.css' } } }
    plugin.Rule(frame)
    expect(frame.selector).toBe('from')
  })
  it('leaves every rule of a sheet that declares a namespace alone, however deep the rule stands', () => {
    // A default namespace narrows what `*` matches, and the weight the rewrite makes up is written `:is(*, P)`.
    const sheet = root({ type: 'atrule', name: 'NameSpace' }, { type: 'rule' })
    expect(after(rule('/repo/web/src/a.css', sheet))).toBe('.a :is(b, i)')
    expect(after(rule('/repo/web/src/a.css', { type: 'atrule', name: 'media', parent: sheet }))).toBe('.a :is(b, i)')
    expect(after(rule('/repo/web/src/a.css', { type: 'atrule', name: 'media', parent: root({ type: 'atrule', name: 'import' }) }))).toBe('.a b, .a i')
    expect(declaresNamespace('@charset "utf-8"; @namespace svg url(http://www.w3.org/2000/svg); a {}')).toBe(true)
    expect(declaresNamespace('/* @namespace x; */ .namespace {}')).toBe(false)
  })
})


describe('the build\'s rewrite, on every style sheet of web/src', () => {
  const all = shipped(true)
  const rewritten = all.filter((s) => s.selector !== s.source)

  it('finds list subjects to rewrite', () => {
    expect(rewritten.length).toBeGreaterThan(300)
  })
  it('gives every selector it writes a key, and the specificity of the selector it came from', () => {
    // The weight as this module reads it (one reader, the one the rewrite works by): a slip of that
    // reader would show on both sides alike, so the engines are asked too, for every one of these
    // (new-row-rule-attempts.spec.ts, "weighs what its source weighs").
    const weight = (selector: string) => specificityOf(selector)?.join() ?? `not read: ${selector}`
    const wrong = rewritten.filter((s) => subjectKey(s.selector).blinkBucket === 'universal' || weight(s.selector) !== weight(s.source) || !specificityOf(s.source))
    expect(wrong.map((s) => `${s.file}: ${s.source} -> ${s.selector}`)).toEqual([])
  })
  it('reads whole every list subject of web/src: one it could not read would ship as written, and is named here', () => {
    const lists = [...new Set(all.filter((s) => { try { return /:(?:is|where)\(/i.test(subjectOf(s.source)) } catch { return true } }).map((s) => `${s.file}: ${s.source}`))]
    expect(lists.length).toBeGreaterThan(200)
    expect(lists.filter((line) => !readsWhole(line.slice(line.indexOf(': ') + 2)))).toEqual([])
  })
  it('writes only selectors another parser parses, wherever that parser parses the selector it was given', async () => {
    const sources = [...new Set(rewritten.map((s) => s.source))]
    const badSources = new Set(await unparsed(sources))
    expect([...badSources], 'a selector of web/src esbuild cannot parse').toEqual([])
    const written = [...new Set(rewritten.filter((s) => !badSources.has(s.source)).map((s) => s.selector))]
    expect(written.length).toBeGreaterThan(sources.length)
    expect(await unparsed(written)).toEqual([])
  })
  it('has a judge that would have seen what the rewrite once wrote', async () => {
    // What keySubject made of `.x :is(.\31 0, .b)` and of `ns|*:is(.a, .b)` before it read whole.
    const once = ['.x 0:where(.\\31 0):is(*, ._)', '.x .a|*', '.ans|*', '.a [x']
    expect(await unparsed(['.fine .b:is(*, _ _#_._)', ...once, '.fine :where(.y.z):is(.x, .y.z, #w .v)'])).toEqual(once)
  })
  it('is given no sheet that declares a namespace', () => {
    // None today: the build would leave such a sheet as written, and its list subjects would be debt.
    expect(walk(SRC, ['.css']).filter((file) => declaresNamespace(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(SRC, file))).toEqual([])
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
  it('is applied by the build, to the sheets under web/src', () => {
    expect(BUILD_REWRITES, "web/vite.config.ts: const keyedSheets = keyedSubjects({ under: path.resolve(__dirname, 'src'), real: fs.realpathSync }), handed to css.postcss.plugins, and keyedSubjectsReach(keyedSheets, ...) among the build's plugins").toBe(true)
  })
})


describe('the forms the strict reader takes, each written out for the judges', () => {
  const all = generated()
  const changed = all.map((g) => ({ source: g.selector, out: keySubject(g.selector) })).filter((p) => p.out.length > 1 || p.out[0] !== p.source.trim())

  it('names in the table every form the reader takes, and no other', () => {
    expect(FORMS.map((r) => r.form).sort()).toEqual([...READER_FORMS].sort())
    expect(new Set(FORMS.map((r) => r.form)).size).toBe(FORMS.length)
  })
  it('writes each form in a selector the reader reads whole by taking that form, and the reader takes no form but the named', () => {
    expect(FORMS.map((r) => r.form).filter((form) => !all.some((g) => g.form === form && formsRead(g.selector)?.includes(form)))).toEqual([])
    const taken = new Set(all.flatMap((g) => formsRead(g.selector) ?? []))
    expect([...taken].filter((form) => !READER_FORMS.includes(form))).toEqual([])
    expect(READER_FORMS.filter((form) => !taken.has(form))).toEqual([])
  })
  it('writes each pseudo-class the reader takes outside a list, in a compound and after the list', () => {
    const row = FORMS.find((r) => r.form === 'pseudo-class')!
    expect([...ENGINE_PSEUDO_CLASSES].filter((name) => !row.compounds.includes(`.a:${name}`) || !row.suffixes!.includes(`:${name}`))).toEqual([])
  })
  it('rewrites most of them, each into selectors with a key, read whole, of the weight this module reads for the source', () => {
    expect(changed.length).toBeGreaterThan(2000)
    const weight = (selector: string) => specificityOf(selector)?.join() ?? 'not read'
    const wrong = changed.flatMap((p) => p.out.filter((o) => !readsWhole(o) || subjectKey(o).blinkBucket === 'universal' || weight(o) !== weight(p.source)).map((o) => `${p.source} -> ${o}`))
    expect(wrong).toEqual([])
  })
  it('writes only selectors another parser parses, wherever that parser parses the source', async () => {
    const refused = new Set(await unparsed([...new Set(changed.map((p) => p.source))]))
    const written = [...new Set(changed.filter((p) => !refused.has(p.source)).flatMap((p) => p.out))]
    expect(written.length).toBeGreaterThan(2000)
    expect(await unparsed(written)).toEqual([])
  })
})


/**
 * How many selectors the baseline holds (2026-12-22: 252, as this count was first held; for some
 * hours 253, with one the baseline took in on trunk before the count was held,
 * `:where(:has(> .thread-ack-stay-label[data-at-press]))` of styles/thread-ack-stay.css, which names
 * the elements it is for now; 249 since the rule above a docked terminal and the two that gave a
 * panel's first flow child its margin under an open split left the sheets,
 * css-whole-subtree-names-ratchet.test.ts; 248 since the bar above a chat keeps its keys in the min room,
 * which took one rule of styles/top-thread.css out). It only goes down. A record run cannot raise the baseline, but a
 * rule renamed or a sheet moved needs CSS_UNIVERSAL_RECORD_ADD=1, which takes in every new selector
 * the tree holds at that moment: a rename leaves this number as it is, and an addition has to raise
 * it here, where it is read.
 */
const UNIVERSAL_SUBJECTS = 248

describe('selectors the browser tries on every element', () => {
  // As the build ships them: a build that does not rewrite ships every list subject as written.
  const universal = shipped(BUILD_REWRITES).filter((s) => !RUNTIME_SHEETS.has(s.file) && subjectKey(s.selector).ownBucket === 'universal')
  const debt: Debt = {}
  // An exemption covers a selector in its own sheet, as many times as it names.
  const exempted: Record<string, number> = {}
  for (const s of universal) {
    const exempt = EXEMPT[s.file]?.[s.selector]
    const key = `${s.file}: ${s.selector}`
    if (exempt && (exempted[key] ?? 0) < exempt.times) exempted[key] = (exempted[key] ?? 0) + 1
    else (debt[s.file] ??= []).push(s.selector)
  }
  for (const list of Object.values(debt)) list.sort()

  if (process.env.CSS_UNIVERSAL_RECORD === '1') {
    const add = process.env.CSS_UNIVERSAL_RECORD_ADD === '1'
    const { next, added, dropped } = recorded(JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Debt, debt, add)
    fs.writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n')
    console.warn(`css-universal-subjects-baseline.json: ${dropped.length} taken out${dropped.length ? `:\n  ${dropped.join('\n  ')}` : ''}`)
    if (added.length) console.warn(add
      ? `css-universal-subjects-baseline.json: ${added.length} PUT IN (CSS_UNIVERSAL_RECORD_ADD=1), each tried on every element from now on:\n  ${added.join('\n  ')}`
      : `css-universal-subjects-baseline.json: ${added.length} NOT put in (a record run only takes out; name the elements instead, see "gains none"):\n  ${added.join('\n  ')}`)
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Debt

  it('gains none: a new rule names its subject by a class, a tag or an attribute', () => {
    const added = Object.entries(debt).flatMap(([file, list]) => without(list, baseline[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(added, 'these selectors are tried on EVERY element the page styles (their subject has no id, class, attribute or tag). Name the elements: `.box > .box-item` in place of `.box > *`, `.box span` in place of `.box :not(.x)`. See web/css-subject-keys.ts').toEqual([])
  })

  it('keeps no entry for a selector that is gone: the baseline only shrinks', () => {
    const gone = Object.entries(baseline).flatMap(([file, list]) => without(list, debt[file] ?? []).map((selector) => `${file}: ${selector}`))
    expect(gone, 'gone from the style sheets: lower the baseline with CSS_UNIVERSAL_RECORD=1 bun run test:focus tests/web/css-subject-keys.test.ts').toEqual([])
  })

  it('exempts a selector in its own sheet only, as many times as it stands there', () => {
    const found = Object.fromEntries(Object.entries(EXEMPT).flatMap(([file, list]) => Object.keys(list).map((selector) => [`${file}: ${selector}`, exempted[`${file}: ${selector}`] ?? 0])))
    const named = Object.fromEntries(Object.entries(EXEMPT).flatMap(([file, list]) => Object.entries(list).map(([selector, e]) => [`${file}: ${selector}`, e.times])))
    expect(found).toEqual(named)
    // The same text anywhere else is debt: named in the baseline or refused by "gains none".
    const elsewhere = universal.filter((s) => Object.values(EXEMPT).some((list) => s.selector in list) && !EXEMPT[s.file]?.[s.selector])
    for (const s of elsewhere) expect(debt[s.file], `${s.file}: ${s.selector}`).toContain(s.selector)
  })

  it('holds no more of them than were counted', () => {
    const count = Object.values(baseline).reduce((n, l) => n + l.length, 0)
    expect(Object.values(debt).reduce((n, l) => n + l.length, 0)).toBe(count)
    expect(count, `the baseline holds ${count}: lower UNIVERSAL_SUBJECTS to it when one is gone; a new one names its subject, it is not added`).toBe(UNIVERSAL_SUBJECTS)
  })
})

// ── A styled compound whose only key is the class, id or style attribute ─────────────────────

/**
 * `.x [class*="icon-"]` has a key by this file's reading, an attribute, and is still tried on
 * nearly every element. Chromium files a rule under the NAME of its attribute and tries it on every
 * element that carries an attribute of that name, whatever the value (Chromium 145 rule_set.cc:
 * `AddToBucket(values.attr_name, attr_rules_, rule_data)`; element_rule_collector.cc collects
 * `AttrRules(name)` for each attribute of the element): nearly every element has a class, and many
 * a style. WebKit files no rule under class, id or style at all (css-state-keys.ts NOT_A_KEY), so
 * there such a rule is tried on every element. A tag beside it does not help: the attribute is
 * taken before the tag. The ones the sheets hold are named here, each with why; a new one fails.
 */
const COMMON_ATTRIBUTES: ReadonlySet<string> = new Set(['class', 'id', 'style'])
function commonAttributeOf(complex: string): string | null {
  if (subjectKey(complex).ownBucket !== 'attr') return null
  const attrs = simplesOf(subjectOf(complex)).filter((s) => s.kind === 'attr')
  return attrs.length > 0 && attrs.every((s) => COMMON_ATTRIBUTES.has(s.name.toLowerCase())) ? attrs[0]!.name.toLowerCase() : null
}
const COMMON_ATTRIBUTE_SUBJECTS: Record<string, Record<string, string>> = {
  'styles/settings-nav.css': {
    '.settings-container .settings-pane [id]': 'Chromium tries it on the elements that carry an id, which are few; WebKit on every element. Not measured',
  },
  'styles/status-sections.css': {
    '.status-card-meta > [style*="--wrap-shift"]': 'Chromium tries it on every element with a style attribute; WebKit on every element. A class on the element would name it. Not measured',
  },
}

describe('a styled compound keyed by the class, id or style attribute alone', () => {
  it('takes one whose every attribute is class, id or style, a tag beside it or not', () => {
    expect(commonAttributeOf('.x [class*="icon-"]')).toBe('class')
    expect(commonAttributeOf('.x [class]')).toBe('class')
    expect(commonAttributeOf('.x [style]')).toBe('style')
    expect(commonAttributeOf('.x [ID]')).toBe('id')
    expect(commonAttributeOf('.x span[class^="a"]')).toBe('class')
  })
  it('leaves one with a class, an id or another attribute of its own', () => {
    for (const s of ['.x .y[class*="a"]', '.x #i[style]', '.x [data-a][class]', '.x [data-x]', '.x [aria-hidden="true"]', '.x span']) expect(commonAttributeOf(s), s).toBeNull()
  })
  it('finds only the named ones in the sheets', () => {
    const found: Record<string, string[]> = {}
    for (const s of shipped(BUILD_REWRITES)) if (!RUNTIME_SHEETS.has(s.file) && commonAttributeOf(s.selector)) (found[s.file] ??= []).push(s.selector)
    const named = Object.fromEntries(Object.entries(COMMON_ATTRIBUTE_SUBJECTS).map(([file, list]) => [file, Object.keys(list)]))
    expect(found, 'a selector whose styled compound has no key but the class, id or style attribute: Chromium tries it on every element that carries that attribute, WebKit on every element. Name the element by a class of its own. One that is gone leaves COMMON_ATTRIBUTE_SUBJECTS').toEqual(named)
    for (const list of Object.values(COMMON_ATTRIBUTE_SUBJECTS)) for (const [selector, why] of Object.entries(list)) expect(why.length, selector).toBeGreaterThan(20)
  })
})

// ── What the reader of the sheets takes for granted ──────────────────────────────────────────

/**
 * The places of `css` where a comment mark stands inside a string or an unquoted `url()`. There
 * it is text, not a comment; sheetSelectors drops comments before it looks at strings, so it would
 * lose every rule from such a mark to the next end of a comment, and each list in these files
 * would miss them without a word.
 */
function commentMarksInText(css: string): number[] {
  const at: number[] = []
  let i = 0
  while (i < css.length) {
    const c = css[i]!
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 2
    } else if (c === '"' || c === "'") {
      let j = i + 1
      for (; j < css.length && css[j] !== c && css[j] !== '\n'; j++) {
        if (css[j] === '\\') j++
        else if (css[j] === '/' && css[j + 1] === '*') at.push(j)
      }
      i = j + 1
    } else if (/^url\(\s*(?!["'])/i.test(css.slice(i, i + 12)) && !/[\w-]/.test(css[i - 1] ?? '')) {
      const end = css.indexOf(')', i)
      const stop = end < 0 ? css.length : end
      for (let j = i; j < stop; j++) if (css[j] === '/' && css[j + 1] === '*') at.push(j)
      i = stop + 1
    } else i++
  }
  return at
}

describe('the sheets hold nothing the reader would read as a comment and is not one', () => {
  it('finds a comment mark inside a string or an unquoted url(), and none outside', () => {
    expect(commentMarksInText('.a { content: "/* not a comment"; } .b { color: red; } /* a comment */')).toHaveLength(1)
    expect(commentMarksInText(".a::before { content: 'x /* y */ z'; }")).toHaveLength(1)
    expect(commentMarksInText('.a { background: url(data:image/svg+xml;x/*y) }')).toHaveLength(1)
    expect(commentMarksInText('/* "a string in a comment /* " */ .a { content: "\\"" } .b { background: url("a/*b") }')).toHaveLength(1)
    expect(commentMarksInText('/* one */ .a { color: red } /* two */ .b::after { content: "*/" }')).toEqual([])
  })
  it('no sheet of web/src holds one', () => {
    const found = walk(SRC, ['.css']).sort().flatMap((file) => {
      const css = fs.readFileSync(file, 'utf8')
      return commentMarksInText(css).map((i) => `${path.relative(SRC, file)}:${css.slice(0, i).split('\n').length}`)
    })
    expect(found, 'a comment mark inside a string or an unquoted url(): the reader these lists stand on (web/css-subject-keys.ts sheetSelectors) drops comments before it honours strings, and would lose the rules that follow. Write the mark with an escape (`\\2f *`), or teach the reader strings first').toEqual([])
  })
})

describe('recorded: what a record run writes', () => {
  const baseline: Debt = { 'a.css': ['.a > *', '.a > *', '.b > *'], 'gone.css': ['.g > *'] }
  const debt: Debt = { 'a.css': ['.a > *', '.new > *'], 'new.css': ['*'] }

  it('takes out what is gone and puts nothing in', () => {
    expect(recorded(baseline, debt, false)).toEqual({
      next: { 'a.css': ['.a > *'] },
      added: ['a.css: .new > *', 'new.css: *'],
      dropped: ['a.css: .a > *', 'a.css: .b > *', 'gone.css: .g > *'],
    })
  })
  it('puts a new entry in only when told to, and names it', () => {
    expect(recorded(baseline, debt, true)).toEqual({
      next: { 'a.css': ['.a > *', '.new > *'], 'new.css': ['*'] },
      added: ['a.css: .new > *', 'new.css: *'],
      dropped: ['a.css: .a > *', 'a.css: .b > *', 'gone.css: .g > *'],
    })
  })
  it('writes back the baseline it was given when nothing changed', () => {
    const same: Debt = { 'a.css': ['.a > *', '.a > *', '.b > *'], 'gone.css': ['.g > *'] }
    expect(recorded(baseline, same, false)).toEqual({ next: baseline, added: [], dropped: [] })
  })
  it('counts a selector written twice as two', () => {
    expect(recorded({ 'a.css': ['.a > *'] }, { 'a.css': ['.a > *', '.a > *'] }, false)).toEqual({ next: { 'a.css': ['.a > *'] }, added: ['a.css: .a > *'], dropped: [] })
  })
})

describe('highlightRulePlace: where a rule on a highlight pseudo-element stands', () => {
  it('knows the pseudo-element alone, the only form Blink keeps one style per subtree for', () => {
    for (const s of ['::selection', '*::selection', '::highlight(thread-mark-28)', ' *::highlight(a) ', '::target-text', '::search-text']) expect(highlightRulePlace(s), s).toBe('alone')
  })
  it('knows one on a subject with a key of its own', () => {
    for (const s of ['.chip::selection', 'pre::selection', '.a b.c::selection', '[data-x]::highlight(a)', '#i::selection', '.a > .b:hover::selection', '.chip::selection:window-inactive']) expect(highlightRulePlace(s), s).toBe('on')
  })
  it('knows one under a selector: the subject has no key and the pseudo-element is not alone', () => {
    for (const s of ['.box ::selection', '.box *::selection', '.box > ::selection', '.box ~ *::highlight(a)', ':not(.a)::selection', ':focus::selection', '[data-theme="dark"] ::highlight(a)', ':root:not([data-theme]) ::highlight(a)']) expect(highlightRulePlace(s), s).toBe('under')
  })
  it('knows one with a pseudo-class after the pseudo-element: it is not alone either', () => {
    // 2026-12-17, a review: these read as no highlight rule at all, so the guard below let them by.
    for (const s of ['.box ::selection:window-inactive', '::selection:window-inactive', '*::highlight(a):hover', '.box > ::target-text:focus']) expect(highlightRulePlace(s), s).toBe('under')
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
