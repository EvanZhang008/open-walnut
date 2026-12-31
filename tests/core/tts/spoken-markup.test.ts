/**
 * What of a reply is markup with no words (src/core/tts/spoken-markup.ts), and the cases every
 * reader agrees on (tests/fixtures/spoken-text/cases.json): here the server's reading of a whole
 * reply; tests/web/voice/spoken-parity.test.ts reads the same cases as they stream.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blockEnd, frontMatterEnd, rawEnd, scanFrom, tagAt, withoutMarkup } from '../../../src/core/tts/spoken-markup'
import { prepareSpokenText, spokenPart } from '../../../src/core/tts/spoken-text'

interface Case { name: string; raw: string; spoken: string | null; read?: string }
const CASES = (JSON.parse(readFileSync('tests/fixtures/spoken-text/cases.json', 'utf8')) as { cases: Case[] }).cases

describe('spoken text: the shared cases, read whole on the server', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(prepareSpokenText(c.raw)?.text ?? null).toBe(c.read ?? c.spoken)
  })
})

describe('a tag is taken whole', () => {
  it('its quoted attributes included: a full stop or a greater-than sign inside one does not end it', () => {
    const text = '<walnut-card thread="th-1" latest="Fixed. A -> B"/> after'
    expect(tagAt(text, 0)).toEqual({ name: 'walnut-card', closing: false, selfClosing: true, end: text.indexOf(' after') })
    expect(tagAt("<a title='x > y'>", 0)).toMatchObject({ name: 'a', selfClosing: false })
    expect(tagAt('</DIV >', 0)).toMatchObject({ name: 'div', closing: true })
  })

  it('a tag the text ends inside is partial, at any cut', () => {
    const text = '<walnut-card thread="th-1" latest="Fixed. A -> B"/>'
    for (let n = 1; n < text.length; n++) expect(tagAt(text.slice(0, n), 0), text.slice(0, n)).toBe('partial')
    expect(tagAt('<!-- half', 0)).toBe('partial')
  })

  it('what only looks like one is not: a comparison, a heart, a mail address, prose over two lines', () => {
    for (const text of ['< 5 items', '<3 you', '<me@example.com>', 'a <b and c\nd > e'.slice(2)]) expect(tagAt(text, 0), text).toBeNull()
  })

  it('a widget\'s opening tag may run over lines', () => {
    expect(tagAt('<div\n  style="display:flex"\n>', 0)).toMatchObject({ name: 'div' })
  })

  it('only when it begins its line, and never over a blank line', () => {
    const prose = 'Wrap it in a <div\n- 3 -> 4 mapping'
    expect(tagAt(prose, prose.indexOf('<'))).toBeNull()
    expect(tagAt('  <div\n- 3 -> 4 mapping', 2)).toMatchObject({ name: 'div' })
    expect(tagAt('<div\n \t\n3 -> 4', 0)).toBeNull()
    expect(tagAt('<style\n\n.a > .b {}', 0)).toBeNull()
    // The caller's count of lines wins over the text's: what stands before it may be gone by then.
    expect(tagAt(prose, prose.indexOf('<'), true)).toMatchObject({ name: 'div' })
  })

  it('or when its next line is an indented attribute, told as soon as that line shows it', () => {
    const widget = 'Result: <div\n  class="x">\n<b>42</b>'
    const at = widget.indexOf('<')
    expect(tagAt(widget, at)).toMatchObject({ name: 'div', end: widget.indexOf('\n<b>') })
    expect(tagAt('Here: <style\n\tmedia = "x">', 6)).toMatchObject({ name: 'style' })
    // Not yet known while the next line may still become an attribute; known at the first character that says no.
    for (const cut of ['Result: <div\n', 'Result: <div\n  ', 'Result: <div\n  cla', 'Result: <div\n  class ']) expect(tagAt(cut, at), JSON.stringify(cut)).toBe('partial')
    for (const prose of ['Wrap it in a <div\n-', 'Wrap it in a <div\nb', 'Wrap it in a <div\n  and k', 'Wrap it in a <div\n  3', 'Wrap it in a <div\n\n', 'Wrap it in a <div\n  \n']) {
      expect(tagAt(prose, prose.indexOf('<')), JSON.stringify(prose)).toBeNull()
    }
    // Only an element written as markup: another tag never runs over a line break.
    expect(tagAt('Use a <b\n  class="x">', 6)).toBeNull()
  })

  it('a line break ends what may not run over lines, inside a quote too', () => {
    const text = "Keep x <y so it's fast.\n\nDon't use -> here."
    expect(tagAt(text, text.indexOf('<'))).toBeNull()
    expect(tagAt('<a title="x\ny">', 0)).toBeNull()
    expect(tagAt('<div title="a\nb">', 0)).toMatchObject({ name: 'div' })
    expect(tagAt('<div title="a\n\nb">', 0)).toBeNull()
  })

  it('a type written right after a name is no tag; an element of HTML there is', () => {
    // A type or a comparison: a name in mixed case, of one letter, or that is no element.
    for (const text of ['Option<String>', 'List<int>', 'Promise<void>', 'parse<T>(x)', 'Foo<Div>', 'x<y z>', 'Box<a>', 'a<b and c>d', 'i<p>', 'Array<object>', 'Foo<T = string>', 'Vec<u8>']) {
      expect(tagAt(text, text.indexOf('<')), text).toBeNull()
    }
    for (const text of ['x<sup>2', 'line<br>', 'Total<div>5', 'word<span class="a">', 'word<walnut-card open="th-1"/>', 'word<walnut-mark>', 'word<x-chart data="1"/>', 'x<var>n', 'Text<STYLE>', 'bold</b>', 'End</String>']) {
      expect(tagAt(text, text.indexOf('<')), text).toMatchObject({ end: text.indexOf('>') + 1 })
    }
    // A name that may still grow is not known yet: "<s" of "<sup>" or of "<string>", "<S" of "<STYLE>" or of "<String>".
    expect(tagAt('x<s', 1)).toBe('partial')
    expect(tagAt('x<S', 1)).toBe('partial')
    expect(tagAt('x<String ', 1)).toBeNull()
  })

  it('a name that is no element of HTML is a word between angle brackets, unless it is written like markup', () => {
    for (const text of ['<branch> is new', '<your-token>.', '<Enter> key', '<T> values', '<String> b', '<y and z> w', '<thinking>I think', '<T = string> is', '<y and z == 3> w', '<object> x']) {
      expect(tagAt(text, 0), text).toBeNull()
    }
    // An attribute, a tag that closes itself, one of Walnut's own, a closing tag.
    for (const text of ['<x-chart data="1,2">', '<path d="M0 0"/>', '<Chart data={rows} />', '<my-el/>', '<walnut-choice>', '<walnut-card open="th-1"/>', '</thinking>', '<object data="a.pdf">']) {
      expect(tagAt(text, 0), text).toMatchObject({ end: text.length })
    }
    // Told only where it ends: until then more may come.
    expect(tagAt('<branch', 0)).toBe('partial')
    expect(tagAt('<branch ', 0)).toBe('partial')
    expect(tagAt('<x-chart data=', 0)).toBe('partial')
  })

  it('such a name alone on its line is markup; one that only begins its line, or that ends the text, is a word', () => {
    for (const text of ['<thinking>\nI think', 'Steps:\n  <Step> \t\r\n  Open', '<your-token>\n', '<Card>\r\n']) {
      expect(tagAt(text, text.indexOf('<')), JSON.stringify(text)).toMatchObject({ end: text.indexOf('>') + 1 })
    }
    for (const text of ['<branch> is new\n', '<branch>.\n', 'Then run cd <dir>\nnext', '<y and z>\nw', '<T = string>\n']) {
      expect(tagAt(text, text.indexOf('<')), JSON.stringify(text)).toBeNull()
    }
    // Told where its line ends, one character after the tag at the soonest: the end of the text is no line end.
    for (const text of ['<branch>', '<branch> ', '<branch> \t', '<branch>\r']) expect(tagAt(text, 0), JSON.stringify(text)).toBe('partial')
    expect(tagAt('<branch> i', 0)).toBeNull()
    // The caller's count of lines decides, as for a widget.
    expect(tagAt('<b></b><thinking>\n', 7, true)).toMatchObject({ name: 'thinking' })
  })

  it('such a name right after a tag that was taken out is markup; the parts of a drawing and of a formula always are', () => {
    const text = 'Here: <svg viewBox="0 0 1 1"><g><text>Label</text></g></svg>'
    const at = text.indexOf('<text>')
    expect(tagAt(text, at)).toBeNull()
    expect(tagAt(text, at, false, true)).toMatchObject({ name: 'text', end: at + 6 })
    // Several words between angle brackets are still words there.
    expect(tagAt('<b><y and z> w', 3, false, true)).toBeNull()
    for (const name of ['g', 'defs', 'tspan', 'mi', 'mo', 'mn', 'mrow', 'msup', 'msub', 'mfrac', 'msqrt', 'mtext']) expect(tagAt(`a <${name}> b`, 2), name).toMatchObject({ name })
    // Names people write as placeholders stay words.
    for (const name of ['text', 'path', 'line', 'use', 'ms']) expect(tagAt(`a <${name}> b`, 2), name).toBeNull()
    expect(withoutMarkup('Press <b>now</b><Enter> or <Ctrl><C>.')).toBe('Press  now   or <Ctrl><C>.')
  })

  it('a text that grows never changes its mind: each shared case, cut anywhere, is partial or what the whole says', () => {
    for (const { raw } of CASES) {
      for (let i = raw.indexOf('<'); i >= 0; i = raw.indexOf('<', i + 1)) {
        const whole = tagAt(raw, i)
        for (let n = i + 1; n < raw.length; n++) {
          const part = tagAt(raw.slice(0, n), i)
          if (part !== 'partial') expect(part, `${JSON.stringify(raw)} at ${i}, cut at ${n}`).toEqual(whole)
        }
      }
    }
  })
})

describe('front matter at the very top', () => {
  const doc = '---\ntitle: Plan\ntags: [a, b]\n---\nHere is the plan.'

  it('ends just after its closing line', () => {
    expect(frontMatterEnd(doc, true)).toBe(doc.indexOf('Here'))
    for (const text of ['---\ntags:\n  - a\n---\nWords.', '---\r\ntitle: Plan\r\n---\r\nWords.', '---  \ntitle: Plan\n\nnote: x\n  ---  \nWords.']) {
      expect(frontMatterEnd(text, true), JSON.stringify(text)).toBe(text.indexOf('Words'))
    }
    // The closing line may be the last one, with no line break after it.
    expect(frontMatterEnd('---\ntitle: Plan\n---', true)).toBe('---\ntitle: Plan\n---'.length)
  })

  it('is not a divider, a rule below words, a top that never closes, or one that runs too long', () => {
    for (const text of [
      'The build passed.\n---\nstatus: green\n---\nMore.',
      '---\nThe build passed.\n---\nDetail.',
      '---\n\ntitle: Plan\n---\nWords.',
      '---\nhttp://example.test/a\n---\nWords.',
      '---\nstatus: green\nThe build passed.',
      '\n---\ntitle: Plan\n---\nWords.',
      `---\ntitle: Plan\n${'x'.repeat(4000)}\n---\nWords.`,
      '',
    ]) expect(frontMatterEnd(text, true), JSON.stringify(text.slice(0, 40))).toBe(0)
  })

  it('is not a sentence between two dividers: a key begins in lower case, and every line has the shape of YAML', () => {
    for (const text of [
      '---\nNote: the build passed.\n---\nDetail here.',
      '---\nAnswer: yes, it passed.\n---',
      '---\nstatus: green\nThe build passed.\n---\nDetail.',
      '---\nstatus: green\n\nAll 42 tests are green.\n---\nDetail.',
      '---\nthe answer: yes\n---\nDetail.',
      '---\ntitle: Plan\nurl:x\n---\nWords.',
      '---\n- a\n---\nWords.',
      '---\n  title: Plan\n---\nWords.',
    ]) expect(frontMatterEnd(text, true), JSON.stringify(text)).toBe(0)
    // A key line, an indented line that goes on the one above, a list item and a blank line are YAML.
    const yaml = '---\ntitle: Plan\ndescription: >\n  Two lines\n\tof text.\ntags:\n- a\n-\n  b: 1\n\nx_1-y: 2\n---\nWords.'
    expect(frontMatterEnd(yaml, true)).toBe(yaml.indexOf('Words'))
  })

  it('a sentence under a top divider is told at its first character that no YAML line begins with', () => {
    // The reader of a stream holds nothing back: -1 would keep the whole reply waiting.
    expect(frontMatterEnd('---\nS', false)).toBe(0)
    expect(frontMatterEnd('---\nstatus: done\n\nT', false)).toBe(0)
    expect(frontMatterEnd('---\nstatus: done\nthe ', false)).toBe(0)
    expect(frontMatterEnd('---\nstatus: done\n-x', false)).toBe(0)
    expect(frontMatterEnd('---\nstatus: done\n--- x', false)).toBe(0)
    // Still open while the last line may become a key, a list item or the closing line.
    for (const text of ['---\n', '---\nstat', '---\nstatus:', '---\nstatus: done\n', '---\nstatus: done\nthe', '---\nstatus: done\n-', '---\nstatus: done\n--', '---\nstatus: done\n---', '---\nstatus: done\n  any words. Here']) {
      expect(frontMatterEnd(text, false), JSON.stringify(text)).toBe(-1)
    }
  })

  it('a text that grows is undecided until it can be told, then says what the whole says', () => {
    const texts = [doc, '---\nstatus: green\nThe build passed.', '- a list\n- of two', '---\nThe build passed.\n---\nDetail.', '--', '---\ntitle:x\n---\n',
      '---\ntitle: Plan\ndescription: >\n  Two lines\ntags:\n- a\n-\n\nx: 2\n  ---  \nWords.', '---\ntitle: Plan\n---x\n---\n', '---\r\ntitle: Plan\r\n- a\r\n---\r\nWords.',
      `---\ntitle: Plan\n${'x'.repeat(4000)}\n---\nWords.`, ...CASES.map((c) => c.raw)]
    for (const text of texts) {
      const whole = frontMatterEnd(text, true)
      for (let n = 0; n <= text.length; n++) {
        const part = frontMatterEnd(text.slice(0, n), false)
        if (part !== -1) expect(part, `${JSON.stringify(text.slice(0, 60))} cut at ${n}`).toBe(whole)
      }
    }
    // Told at once for a reply that opens with words; held only while the top may be one.
    expect(frontMatterEnd('T', false)).toBe(0)
    expect(frontMatterEnd('- a', false)).toBe(0)
    expect(frontMatterEnd('---\ntitle: Plan\nmore', false)).toBe(-1)
    expect(frontMatterEnd(doc.slice(0, doc.indexOf('Here')), false)).toBe(doc.indexOf('Here'))
  })
})

describe('an element skipped whole', () => {
  it('a raw element ends at its closing tag in any case, found as the text grows', () => {
    const text = '<svg><text>Hi.</text>\n\n</SVG> after'
    const scan = scanFrom('svg', 5)
    for (let n = 6; n < text.indexOf('</SVG>') + 6; n++) expect(rawEnd(text.slice(0, n), scan)).toBe(-1)
    expect(rawEnd(text, scan)).toBe(text.indexOf(' after'))
  })

  it('a block ends at its own closing tag, nested ones counted, or at a blank line, whichever comes first', () => {
    const nested = '<div>\n<div>a</div>\nb\n</div>rest'
    expect(blockEnd(nested, scanFrom('div', 5))).toBe(nested.indexOf('rest'))
    const blank = '<div>\na\n \t\nwords</div>'
    expect(blockEnd(blank, scanFrom('div', 5))).toBe(blank.indexOf('words'))
    const open = '<div>\n<span>1</span>'
    expect(blockEnd(open, scanFrom('div', 5))).toBe(-1)
  })

  it('the search goes on from where it stopped: a long drawing fed in small parts is looked at once', () => {
    // 20,000 parts of a 400 KB drawing: looked at again from its start each time, this is 4 GB of text.
    const body = '<path d="M0 0L1 1"/>'.repeat(20_000)
    const scan = scanFrom('svg', 5)
    let text = '<svg>'
    let looked = 0
    for (let i = 0; i < body.length; i += 20) {
      text += body.slice(i, i + 20)
      const from = scan.at
      expect(rawEnd(text, scan)).toBe(-1)
      looked += text.length - from
    }
    expect(looked).toBeLessThan(body.length * 3)
    expect(rawEnd(`${text}</svg>`, scan)).toBe(text.length + 6)
  })
})

describe('the rule that ends what is read', () => {
  it('is not a line of fenced code, closed or not, whatever the fence', () => {
    expect(spokenPart('Run this:\n```yaml\na: 1\n---\nb: 2\n```\nThen deploy.')).toEqual({ head: 'Run this:\n```yaml\na: 1\n---\nb: 2\n```\nThen deploy.', cutAtRule: false })
    expect(spokenPart('Run this:\n~~~\n---\n~~~\nThen deploy.\n---\nDetail.')).toEqual({ head: 'Run this:\n~~~\n---\n~~~\nThen deploy.', cutAtRule: true })
    expect(spokenPart('Run this:\n```\na\n---\nb').cutAtRule).toBe(false)
  })

  it('is not the line that closes front matter, which is left out of what is read', () => {
    expect(spokenPart('---\ntitle: Plan\n---\nThe plan is ready.')).toEqual({ head: 'The plan is ready.', cutAtRule: false })
    expect(spokenPart('---\ntitle: Plan\n---\nThe plan is ready.\n---\nDetail.')).toEqual({ head: 'The plan is ready.', cutAtRule: true })
  })

  it('front matter with nothing that can be said below it is read itself, as a reply that opens with a divider', () => {
    expect(spokenPart('---\nanswer: yes, it passed.\n---')).toEqual({ head: '---\nanswer: yes, it passed.', cutAtRule: false })
    expect(spokenPart('---\nanswer: yes, it passed.\n---\n\n')).toEqual({ head: '---\nanswer: yes, it passed.', cutAtRule: false })
    // What cannot be said below it is still left out, and said to be on screen.
    for (const below of ['| a | b |\n|---|---|', '```sh\nls\n```', '<div>\n<b>42</b>\n</div>', '---']) {
      expect(spokenPart(`---\ntitle: Plan\n---\n${below}`), below).toEqual({ head: '---\ntitle: Plan', cutAtRule: true })
    }
    // Words below it, at once or under a table and a rule: the front matter is left out as before.
    expect(spokenPart('---\nsummary: the build passed.\n---\nDetail here.')).toEqual({ head: 'Detail here.', cutAtRule: false })
    expect(spokenPart('---\ntitle: Plan\n---\n| a |\n\n---\n\nThe build passed.').head).toBe('| a |\n\n---\n\nThe build passed.')
  })
})

describe('markup taken out of a whole text', () => {
  it('tags become spaces, skipped elements line breaks, the words stay', () => {
    expect(withoutMarkup('Use <b>this</b> one.').replace(/\s+/g, ' ')).toBe('Use this one.')
    expect(withoutMarkup('A.\n<div>\n<i>x</i>\n</div>\nB.').replace(/\s+/g, ' ').trim()).toBe('A. B.')
    expect(withoutMarkup('a < b and c > d')).toBe('a < b and c > d')
  })
})
