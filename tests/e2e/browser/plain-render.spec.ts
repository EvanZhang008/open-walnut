/**
 * A render that skips the sanitizer reads, byte for byte, what the sanitizer would have written
 * (web/src/utils/plain-render.ts). The sanitizer is the boundary for text a model wrote, so the
 * shortcut is held to it on 6,000 random renders: words, tags, entities, control characters,
 * Unicode, broken paragraphs. The browser's own parser is the judge, so this runs in a page; it
 * needs no app and no server data.
 */
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { PARAGRAPH_CLASS, plainRender } from '../../../web/src/utils/plain-render'

// The app's own copy: the package is web/'s dependency, not the root's.
const PURIFY = fileURLToPath(new URL('../../../web/node_modules/dompurify/dist/purify.min.js', import.meta.url))

// Unicode, control and markup pieces as test data, written as escapes.
const PIECES = ['alpha', 'Waiting on ', ' ', '  ', '\n', '\t', '\f', '.', ',', '"', "'", '`', '=', '/', '-', '\u4f60\u597d', '\u{1F600}', '\u200b', '\ufeff', '\u2028', '\u0001', '\u007f', '\u0085', '\ud800', '\\', '{{x}}', '${y}', ']]>', '--']
const MARKUP = ['<', '>', '&', '&amp;', '&lt;', '\0', '\r', '\u00a0', '<b>', '</p>', '<p>', '<img src=x onerror=alert(1)>', '<!--']

function random(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return a / 4294967296 }
}

test('a render that skips the sanitizer has its exact bytes', async ({ page }) => {
  const r = random(20261222)
  const pick = (xs: readonly string[]) => xs[Math.floor(r() * xs.length)]!
  const renders = Array.from({ length: 6_000 }, (_, i) => {
    const words = Array.from({ length: Math.floor(r() * 9) }, () => pick(r() < 0.08 ? MARKUP : PIECES)).join('')
    return i % 3 === 0 ? words : i % 3 === 1 ? `<p>${words}</p>` : `<p>${words}</p>\n`
  })
  await page.setContent('<!doctype html><title>plain render</title>')
  await page.addScriptTag({ path: PURIFY })
  for (const classed of [false, true]) {
    const mine = renders.map((html) => plainRender(html, classed))
    const theirs = await page.evaluate(({ list, name }) => {
      const purify = (window as unknown as { DOMPurify: { addHook(at: string, fn: (node: Element) => void): void; removeAllHooks(): void; sanitize(html: string, cfg: object): string } }).DOMPurify
      purify.removeAllHooks()
      if (name) purify.addHook('afterSanitizeAttributes', (node) => { if (node.nodeName === 'P') node.setAttribute('class', name) })
      return list.map((html) => purify.sanitize(html, { FORCE_BODY: true }))
    }, { list: renders, name: classed ? PARAGRAPH_CLASS : null })
    const differ = renders.flatMap((html, i) => (mine[i] === null || mine[i] === theirs[i] ? [] : [JSON.stringify({ html, mine: mine[i], theirs: theirs[i] })]))
    expect(differ.slice(0, 5), 'renders the shortcut writes differently').toEqual([])
    const taken = mine.filter((x) => x !== null).length
    expect(taken, 'the shortcut was taken').toBeGreaterThan(2_000)
    expect(renders.length - taken, 'the sanitizer was needed too').toBeGreaterThan(500)
  }
})
