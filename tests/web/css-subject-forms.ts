/**
 * Selectors written in every form the rewrite's strict reader takes (web/css-subject-keys.ts
 * READER_FORMS), for the two judges of the rewrite that are not the reader itself:
 * tests/web/css-subject-keys.test.ts (another parser) and tests/e2e/browser/new-row-rule-attempts.spec.ts
 * (each engine: the rule parses or not as its source does, applies to the same elements, weighs the same).
 *
 * FORMS names each form with the pieces that spell it; `generated()` writes every piece into a list
 * subject at each place a selector has (an argument of the list, beside the list, after it, in an
 * ancestor, inside a nested list), with the white space and the letter case an author may use.
 * A form the reader takes and this table does not name fails the unit test, and so does a name here
 * the reader does not take: the two are kept the same set.
 */
import { ENGINE_PSEUDO_CLASSES, type ReaderForm } from '../../web/css-subject-keys'

export interface FormRow {
  form: ReaderForm
  /** What the form is, in a few words (the table saved beside the evidence prints it). */
  says: string
  /**
   * Compounds that hold the form: each can stand as an argument of a list, or as an ancestor. Among
   * them spellings the reader refuses (`+ 5`, an unknown name outside a list): the selectors made of
   * those come back as written, and the tests that every other one is read rest on the rest.
   */
  compounds: string[]
  /** The same form as what is appended to a compound (`:hover`, `[a]`, `::before`); none for a tag. */
  suffixes?: string[]
  /** Whole selectors, for a form that is about where things stand and not about one compound. */
  selectors?: string[]
}

const known = [...ENGINE_PSEUDO_CLASSES]

export const FORMS: FormRow[] = [
  { form: 'tag', says: 'a type selector', compounds: ['li', 'span', 'LI', 'a'] },
  { form: 'universal', says: '`*`', compounds: ['*', '*.a'] },
  { form: 'id', says: 'an id', compounds: ['#i', 'li#i'], suffixes: ['#i'] },
  { form: 'class', says: 'a class', compounds: ['.a', '.a.c', '.--a', '.-a', '._a1'], suffixes: ['.c'] },
  { form: 'attribute', says: 'an attribute, by name alone or with a value', compounds: ['[data-a]', 'li[data-a]', '[ data-a ]'], suffixes: ['[data-a]'] },
  { form: 'attribute =', says: 'an attribute whose value is', compounds: ['[data-a=b]', '[data-a = b]'], suffixes: ['[data-a=b]'] },
  { form: 'attribute ~=', says: 'an attribute with a word', compounds: ['[data-a~=b]'], suffixes: ['[data-a~=b]'] },
  { form: 'attribute ^=', says: 'an attribute that starts with', compounds: ['[data-a^=b]'], suffixes: ['[data-a^=b]'] },
  { form: 'attribute $=', says: 'an attribute that ends with', compounds: ['[data-a$=b]'], suffixes: ['[data-a$=b]'] },
  { form: 'attribute *=', says: 'an attribute that holds', compounds: ['[data-a*=b]'], suffixes: ['[data-a*=b]'] },
  { form: 'attribute value as a string', says: 'a quoted value, with whatever it holds', compounds: ['[data-a="b"]', "[data-a='b,c']", '[data-a="b) ]c"]', '[data-a=""]'], suffixes: ['[data-a="b,c"]'] },
  { form: 'attribute value as a name', says: 'an unquoted value that is an identifier', compounds: ['[data-a=b]', '[data-a=b-c]'], suffixes: ['[data-a=b]'] },
  { form: 'attribute flag i', says: 'the case flag `i` (the flag `s`, which one engine reads, is refused)', compounds: ['[data-a="B" i]', '[data-a=B I]', '[data-a="B"  i ]', '[data-a="b" s]', '[data-a=b S]'], suffixes: ['[data-a="B" i]', '[data-a="b" s]'] },
  {
    form: 'pseudo-class', says: 'a pseudo-class without parentheses: outside :is() and :where() one of the names every engine knows (ENGINE_PSEUDO_CLASSES), inside them any name',
    compounds: [...known.map((n) => `.a:${n}`), ':first-child', 'a:link', '.a:unknown-thing', '.a:-webkit-autofill', '.a:HOVER', '.a:hover:first-child'],
    suffixes: [...known.map((n) => `:${n}`), ':unknown-thing', ':-webkit-autofill', ':HOVER'],
  },
  { form: ':is()', says: 'a list that weighs what its heaviest argument weighs', compounds: [':is(.c, .d)', '.a:is(.c)', ':is(.c)', ':IS(.c, .d)', ':is(.c .d, li)', ':is(:is(.c, .d), .a)'], suffixes: [':is(.c, .d)'] },
  { form: ':where()', says: 'a list that weighs nothing', compounds: [':where(.c, .d)', '.a:where(.c)', ':Where(.c, .d)', ':where(:is(.c, .d), .a)'], suffixes: [':where(.c, .d)'] },
  { form: ':not()', says: 'a negated list', compounds: ['.a:not(.c)', '.a:not(.c, .d)', ':not(.c)', 'li:not(:first-child)', '.a:not(:is(.c, .d))', '.a:NOT(.c)'], suffixes: [':not(.c)', ':not(.c, li)'] },
  { form: ':has()', says: 'a relative list', compounds: ['.a:has(.c)', '.a:has(.c, .d)', '.a:has(.c .d)'], suffixes: [':has(.c)'] },
  { form: ':has() with a leading combinator', says: 'a relative selector that opens with `>`, `+` or `~`', compounds: ['.a:has(> .c)', '.a:has(+ .c)', '.a:has(~ .c, > .d)', '.a:has(>.c)'], suffixes: [':has(> .c)'] },
  { form: ':nth-child()', says: 'a position among siblings', compounds: ['.a:nth-child(2)', 'li:nth-child(odd)', ':nth-child(2)'], suffixes: [':nth-child(2)'] },
  { form: ':nth-last-child()', says: 'a position counted from the end', compounds: ['.a:nth-last-child(2)', 'li:nth-last-child(even)'], suffixes: [':nth-last-child(2)'] },
  { form: ':nth-of-type()', says: 'a position among siblings of its type', compounds: ['li:nth-of-type(2)', '.a:nth-of-type(odd)'], suffixes: [':nth-of-type(2)'] },
  { form: ':nth-last-of-type()', says: 'the same counted from the end', compounds: ['li:nth-last-of-type(2)'], suffixes: [':nth-last-of-type(2)'] },
  { form: 'nth even or odd', says: '`even`, `odd`', compounds: ['.a:nth-child(even)', '.a:nth-child(odd)', '.a:nth-child( odd )', '.a:nth-child(ODD)', '.a:nth-child(Even)'] },
  { form: 'nth integer', says: 'an integer, with or without a sign', compounds: ['.a:nth-child(1)', '.a:nth-child(+5)', '.a:nth-child(-5)', '.a:nth-child(0)', '.a:nth-child(+ 5)', '.a:nth-child( + 5 )', '.a:nth-child(- 5)', '.a:nth-child(5 )'] },
  { form: 'nth An', says: 'a step: `n`, `2n`, `-n`', compounds: ['.a:nth-child(n)', '.a:nth-child(2n)', '.a:nth-child(-n)', '.a:nth-child(+n)', '.a:nth-child(-2n)', '.a:nth-child(+ n)', '.a:nth-child(2N)', '.a:nth-child(2 n)'] },
  { form: 'nth An+B', says: 'a step and an offset, spelled without a space', compounds: ['.a:nth-child(2n+1)', '.a:nth-child(2n-1)', '.a:nth-child(-n+3)', '.a:nth-child(+n-1)', '.a:nth-child(n+2)', '.a:nth-child( 2n+1 )', '.a:nth-child(2n + 1)', '.a:nth-child(2n+ 1)', '.a:nth-child(2n +1)', '.a:nth-child(+ 2n+1)', '.a:nth-child(2n+1 )'] },
  { form: 'nth of', says: 'a position among the siblings that match a list', compounds: ['.a:nth-child(2 of .c)', '.a:nth-child(2n+1 of .c, .d)', '.a:nth-last-child(odd of li)', '.a:nth-child(2 OF .c)', '.a:nth-of-type(2 of .c)'] },
  { form: ':lang()', says: 'a language, one plain name (a quoted one and a list of them are refused: not every engine reads those)', compounds: ['.a:lang(en)', '.a:lang( en )', '.a:lang("en")', '.a:lang(en, fr)'], suffixes: [':lang(en)', ':lang("en")'] },
  { form: ':dir()', says: 'a direction', compounds: ['.a:dir(rtl)', '.a:dir(ltr)'], suffixes: [':dir(rtl)'] },
  { form: ':state()', says: 'a custom state', compounds: ['.a:state(on)'], suffixes: [':state(on)'] },
  { form: 'pseudo-element', says: 'a pseudo-element with two colons, by a name the engines know (ENGINE_PSEUDO_ELEMENTS) or any ::-webkit- name: the last thing of a selector', compounds: ['.a::before', '.a::after', '.a::selection', '.a::marker', '.a::placeholder', '.a::first-line', '.a::-webkit-scrollbar', '.a::unknown-thing', '.a::BEFORE', '::before', '.a::part(p)', '.a::slotted(.c)'], suffixes: ['::before', '::after', '::selection', '::marker', '::first-line', '::placeholder', '::-webkit-scrollbar-thumb', '::before:hover', '::selection:window-inactive', '::before:is(.c, .d)', '::after:not(.c)', '::part(p)', '::slotted(.c)', '::cue(.c)', '::unknown-thing', '::-moz-focus-inner', '::backdrop', '::BEFORE'] },
  { form: 'pseudo-element with one colon', says: 'the four pseudo-elements older than the two colons', compounds: ['.a:before', '.a:after', '.a:first-line', '.a:first-letter', ':before'], suffixes: [':before', ':after', ':first-line', ':first-letter', ':before:hover', ':after:is(.c, .d)'] },
  { form: '::highlight()', says: 'a named highlight', compounds: ['.a::highlight(h)'], suffixes: ['::highlight(h)', '::highlight( h )', '::HIGHLIGHT(h)'] },
  { form: 'descendant', says: 'white space between two compounds', compounds: ['.c .a', '.c  .a', '.c\n\t.a'], selectors: ['.x .y :is(.a, .b)', '.x\n:is(.a, .b)', '.x :is(.a .c, .b)', '.x :is(.a, .b) .c'] },
  { form: 'child', says: '`>`', compounds: ['.c > .a', '.c>.a', '.c >.a'], selectors: ['.x > :is(.a, .b)', '.x>:is(.a, .b)', '.x :is(.a > .c, .b)', '.x :is(.a, .b) > .c'] },
  { form: 'next sibling', says: '`+`', compounds: ['.c + .a', '.c+.a'], selectors: ['.x + :is(.a, .b)', '.x+:is(.a, .b)', '.x :is(.a + .c, .b)'] },
  { form: 'later sibling', says: '`~`', compounds: ['.c ~ .a', '.c~.a'], selectors: ['.x ~ :is(.a, .b)', '.x~:is(.a, .b)', '.x :is(.a ~ .c, .b)'] },
]

/** A list written tight, as usual, and loose (white space wherever a list takes it). */
const LISTS: Array<(name: string, args: string[]) => string> = [
  (name, args) => `:${name}(${args.join(',')})`,
  (name, args) => `:${name}(${args.join(', ')})`,
  (name, args) => `:${name}( ${args.join(' ,\n\t')} )`,
]

export interface Generated { form: ReaderForm; selector: string }

/** Every piece of FORMS at every place of a list subject. Each selector is one complex selector. */
export function generated(): Generated[] {
  const out = new Map<string, Generated>()
  const add = (form: ReaderForm, selector: string) => { if (!out.has(`${form}\n${selector}`)) out.set(`${form}\n${selector}`, { form, selector }) }
  for (const row of FORMS) {
    for (const c of row.compounds) {
      for (const list of LISTS) {
        // An argument of the list, first and last, in `:is()` and in `:where()`.
        add(row.form, `.x ${list('is', [c, '.b'])}`)
        add(row.form, `.x ${list('is', ['.b', c])}`)
        add(row.form, `.x ${list('where', [c, '.b'])}`)
      }
      // The only argument, an argument beside a tag (the list's weight then differs by column), and three deep.
      add(row.form, `.x :is(${c})`)
      add(row.form, `.x :is(${c}, li, #i)`)
      add(row.form, `.x :is(:is(${c}, .d), .b)`)
      add(row.form, `.x :is(:where(${c}), .b)`)
      add(row.form, `.x :is(.b:not(${c}), .d)`)
      add(row.form, `.x :is(.b:has(${c}), .d)`)
      // An ancestor of the list subject, with each combinator.
      for (const gap of [' ', ' > ', '+', ' ~ ']) add(row.form, `${c}${gap}:is(.a, .b)`)
      // The list as an argument's own ancestor.
      add(row.form, `.x :is(${c} .d, .b)`)
    }
    for (const s of row.suffixes ?? []) {
      // After the list, before it, on both sides, and after a `:where()` list.
      add(row.form, `.x :is(.a, .b)${s}`)
      add(row.form, `.x :IS(.a,.b)${s}`)
      add(row.form, `.x :where(.a, .b)${s}`)
      add(row.form, `.x ${s}:is(.a, .b)`)
      add(row.form, `.x li${s}:is(.a, .b)`)
      add(row.form, `.x *${s}:is(.a, .b)`)
      add(row.form, `.x :is(.a, li)${s}`)
      add(row.form, `.x :is(.a${s}, .b)${s}`)
    }
    for (const s of row.selectors ?? []) add(row.form, s)
  }
  return [...out.values()]
}
