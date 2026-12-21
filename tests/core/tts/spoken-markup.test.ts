/**
 * What of a reply is markup with no words (src/core/tts/spoken-markup.ts), and the cases every
 * reader agrees on (tests/fixtures/spoken-text/cases.json): here the server's reading of a whole
 * reply; tests/web/voice/spoken-parity.test.ts reads the same cases as they stream.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blockEnd, rawEnd, scanFrom, tagAt, withoutMarkup } from '../../../src/core/tts/spoken-markup'
import { prepareSpokenText } from '../../../src/core/tts/spoken-text'

interface Case { name: string; raw: string; spoken: string | null }
const CASES = (JSON.parse(readFileSync('tests/fixtures/spoken-text/cases.json', 'utf8')) as { cases: Case[] }).cases

describe('spoken text: the shared cases, read whole on the server', () => {
  it.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(prepareSpokenText(c.raw)?.text ?? null).toBe(c.spoken)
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

describe('markup taken out of a whole text', () => {
  it('tags become spaces, skipped elements line breaks, the words stay', () => {
    expect(withoutMarkup('Use <b>this</b> one.').replace(/\s+/g, ' ')).toBe('Use this one.')
    expect(withoutMarkup('A.\n<div>\n<i>x</i>\n</div>\nB.').replace(/\s+/g, ' ').trim()).toBe('A. B.')
    expect(withoutMarkup('a < b and c > d')).toBe('a < b and c > d')
  })
})
