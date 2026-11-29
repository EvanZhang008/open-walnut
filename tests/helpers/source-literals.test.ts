import { describe, it, expect } from 'vitest'
import { blankComments, literalEnd, quotedStrings, sourceLiterals } from './source-literals'

describe('quotedStrings reads the single-quoted strings as the language does', () => {
  it('skips an apostrophe in a line comment (2026-11-29: "a service set\'s processes" read as a path)', () => {
    const block = "[\n  'src/a.ts', // a service set's processes\n  'src/b.ts', // the host's copy\n  'src/c.ts',\n]"
    expect(quotedStrings(block)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts'])
  })

  it('skips block comments and doc comments', () => {
    expect(quotedStrings("/* it's here */ 'a', /**\n * the op's words\n */ 'b'")).toEqual(['a', 'b'])
  })

  it("reads a '//' inside a string as the string, not a comment", () => {
    expect(quotedStrings("['https://x.example/a', 'b'] // c's")).toEqual(['https://x.example/a', 'b'])
  })

  it('honours escapes: an escaped quote ends nothing, and the value is decoded', () => {
    expect(quotedStrings("'it\\'s', 'a\\\\', 'b', '\\u2026', '\\x41\\n'")).toEqual(["it's", 'a\\', 'b', '\u2026', 'A\n'])
  })

  it('starts nothing at an apostrophe inside a double-quoted string', () => {
    expect(quotedStrings(`"don't", 'x', "it's"`)).toEqual(['x'])
  })

  it("starts nothing in a template's text, and reads the strings in its ${...} as code", () => {
    expect(quotedStrings("`it's ${on ? 'inner' : ''} and ${ { a: 'deep' }.a } done`, 'after'")).toEqual(['inner', '', 'deep', 'after'])
  })

  it("gives a template's text parts around its ${...}, nested templates and braces included", () => {
    const [t] = sourceLiterals("`a ${x ? `in ${y}` : '}'} b ${ {k: 1}.k } c`")
    expect(t!.parts).toEqual(['a ', ' b ', ' c'])
  })

  it('reads a regular expression as one token, and a division as no regular expression', () => {
    expect(quotedStrings("const re = /'([^']+)'/g; 'x'")).toEqual(['x'])
    expect(quotedStrings("const n = a / 2 + 'y' / 3")).toEqual(['y'])
    // A pattern never runs past its line, an escaped newline included.
    expect(quotedStrings("x = /a\\\n'z' / 2")).toEqual(['z'])
  })

  it('keeps an escape that names no character as it is written', () => {
    expect(quotedStrings("'\\u{110000}'")).toEqual(['\\u{110000}'])
  })

  it('keeps the empty string, and an unclosed string ends at its line', () => {
    expect(quotedStrings("'', 'a'")).toEqual(['', 'a'])
    expect(quotedStrings("const s = 'oops\n'next'")).toEqual(['next'])
  })

  it('keeps only the values a filter matches', () => {
    expect(quotedStrings("'src/a.ts', 'b', 'src/c.tsx', 'src/d.ts'", /^src\/.+\.ts$/g)).toEqual(['src/a.ts', 'src/d.ts'])
  })
})

describe('sourceLiterals', () => {
  it('lists every literal with its kind, body, value and place, in source order', () => {
    const src = `x = "a\\"b" + \`t\${'i'}\` + /p'/gi // 'no'`
    const lits = sourceLiterals(src)
    expect(lits.map((l) => [l.quote, l.body, l.value])).toEqual([
      ['"', 'a\\"b', 'a"b'], ['`', "t${'i'}", "t${'i'}"], ["'", 'i', 'i'], ['/', "p'", "p'"],
    ])
    expect(lits[3]!.flags).toBe('gi')
    expect(lits[1]!.parts).toEqual(['t', ''])
    for (const l of lits) expect(src.slice(l.start, l.end).startsWith(l.quote)).toBe(true)
    expect(src.slice(lits[0]!.start, lits[0]!.end)).toBe('"a\\"b"')
  })
})

describe('blankComments and literalEnd', () => {
  it('blanks comments in place and keeps strings that look like comments', () => {
    const src = "a('//x') // it's\n/* b's */ c"
    const out = blankComments(src)
    expect(out).toHaveLength(src.length)
    expect(out).toBe("a('//x')        \n          c")
  })

  it('gives the end of the literal at an index, or -1', () => {
    expect(literalEnd("x = 'ab' + 1", 4)).toBe(8)
    expect(literalEnd('x = `a${"}"}b` + 1', 4)).toBe(14)
    expect(literalEnd('x = a / 2', 6)).toBe(-1)
  })
})
