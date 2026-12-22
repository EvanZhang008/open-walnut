import { describe, it, expect, vi } from 'vitest';
import DOMPurify from 'dompurify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classParagraph, renderMarkdownWithRefs, PARAGRAPH_CLASS } from '@/utils/markdown';

const WEB = fileURLToPath(new URL('../../../web/src', import.meta.url));

/**
 * `paragraphClass` puts PARAGRAPH_CLASS on every <p> the sanitizer keeps, for a box whose CSS spaces
 * a paragraph after a paragraph with `p.md-para + p` instead of a bare `p + p` (Chrome files a bare
 * one in a set for the whole page: tests/web/css-has-invalidation-ratchet.test.ts, shape 2). The
 * sanitizer's own hook adds it (markdown.ts classParagraph, inside withParagraphClass), so marked's
 * paragraphs, a <p> the model wrote as HTML and one the parser split off around a block element all
 * carry it. This DOM (linkedom) runs no sanitizer, so a render here carries no class at all: the hook
 * is held on elements below, and the page's own renders of every shape, in both engines, in
 * tests/e2e/browser/paragraph-pair-spacing.spec.ts.
 * As the two renders read the same here, the cache key is held by counting the sanitizer's calls:
 * a render with the option must not be served the cached one without it (markdown.ts `P\0`).
 */
const CORPUS = [
  'One line.',
  'First paragraph.\n\nSecond paragraph.\n\nThird.',
  'Para before a list.\n\n- one\n- two\n\nPara after a list.',
  '> quoted first\n>\n> quoted second\n\nafter the quote',
  '<p>Written as HTML.</p>\n\nA markdown paragraph after it.',
  'Words before <div>a block</div> words after.\n\nThe next paragraph.',
  // Unicode test data: CJK and an emoji, written as escapes.
  '\u4f60\u597d\u3002\n\n\u7b2c\u4e8c\u6bb5 \u{1F600}',
]

const element = (html: string): Element => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box.firstElementChild!
}

describe('the sanitizer hook that marks paragraphs', () => {
  it('a <p> gets the class', () => {
    const p = element('<p>words</p>')
    classParagraph(p)
    expect(p.getAttribute('class')).toBe(PARAGRAPH_CLASS)
  })

  it('a <p> with a class keeps it and gets the class beside it', () => {
    const p = element('<p class="wnm-note">words</p>')
    classParagraph(p)
    expect(p.getAttribute('class')).toBe(`wnm-note ${PARAGRAPH_CLASS}`)
  })

  it('a <p> that has the class already is left as it is', () => {
    const p = element(`<p class="x ${PARAGRAPH_CLASS}">words</p>`)
    classParagraph(p)
    expect(p.getAttribute('class')).toBe(`x ${PARAGRAPH_CLASS}`)
  })

  it('any other element is left as it is', () => {
    for (const html of ['<div>words</div>', '<span class="a">words</span>', '<blockquote><p>inner</p></blockquote>', '<pre>code</pre>']) {
      const el = element(html)
      const before = el.outerHTML
      classParagraph(el)
      expect(el.outerHTML, html).toBe(before)
    }
  })
})

describe('a markdown render with the option, in this DOM', () => {
  it('without the option, no paragraph carries the class', () => {
    for (const text of CORPUS) expect(renderMarkdownWithRefs(text, '/tmp/example'), text).not.toContain(PARAGRAPH_CLASS)
  })

  it('with it, no sanitizer runs here, so the markup is the same and no paragraph carries the class', () => {
    for (const text of CORPUS) {
      expect(renderMarkdownWithRefs(text, '/tmp/example', undefined, { paragraphClass: true }), text).toBe(renderMarkdownWithRefs(text, '/tmp/example'))
    }
  })

  it('a render with the option and one without take two places in the cache', () => {
    // A text no other test renders, so the first render is not cached yet.
    const text = `Cache key ${Date.now().toString(36)} ${Math.random().toString(36).slice(2)}.\n\nSecond paragraph.`
    const sanitize = vi.spyOn(DOMPurify, 'sanitize')
    try {
      renderMarkdownWithRefs(text)
      const off = sanitize.mock.calls.length
      expect(off, 'a render runs the sanitizer').toBeGreaterThan(0)
      renderMarkdownWithRefs(text)
      expect(sanitize.mock.calls.length, 'the same render again is the cached one').toBe(off)
      renderMarkdownWithRefs(text, undefined, undefined, { paragraphClass: true })
      const on = sanitize.mock.calls.length
      expect(on, 'the render with the option is its own, never the cached one without it').toBeGreaterThan(off)
      renderMarkdownWithRefs(text, undefined, undefined, { paragraphClass: true })
      expect(sanitize.mock.calls.length, 'and it is cached under its own key').toBe(on)
    } finally {
      sanitize.mockRestore()
    }
  })
})

/** Every CSS file under web/src. */
function cssFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) cssFiles(p, out)
    else if (e.name.endsWith('.css')) out.push(p)
  }
  return out
}

/** Every TSX file under web/src. */
function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) tsxFiles(p, out)
    else if (e.name.endsWith('.tsx')) out.push(p)
  }
  return out
}

describe('a rule that reads the paragraph class has a box that asks for it', () => {
  it('the box a `.md-para` rule opens with draws its words with paragraphClass', () => {
    const tsx = tsxFiles(WEB).map((f) => ({ f, src: fs.readFileSync(f, 'utf-8') }))
    const rules: string[] = []
    const missing: string[] = []
    for (const file of cssFiles(WEB)) {
      const css = fs.readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const m of css.matchAll(/([^{}]+)\{/g)) {
        for (const sel of m[1]!.split(',').map((s) => s.trim()).filter((s) => s.includes(`.${PARAGRAPH_CLASS}`))) {
          const box = /\.([\w-]+)/.exec(sel)![1]!
          rules.push(sel)
          const drawers = tsx.filter(({ src }) => new RegExp(`className=["{\`][^>]*\\b${box}\\b`).test(src))
          if (!drawers.some(({ src }) => /<AgentText\b[^>]*\bparagraphClass\b/.test(src))) missing.push(`${path.relative(WEB, file)}: ${sel} (box .${box}: ${drawers.map(({ f }) => path.relative(WEB, f)).join(', ') || 'no TSX draws it'})`)
        }
      }
    }
    expect(rules.length, 'the rules that read the class are found').toBeGreaterThanOrEqual(2)
    expect(missing, 'a box whose CSS reads `p.md-para` renders its AgentText with paragraphClass').toEqual([])
  })
})
