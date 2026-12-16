/**
 * Guard: Walnut's paired tags a client reads back from a reply's served text (CLIENT_READ_TAGS,
 * src/lib/thread-line-patterns.ts) stay in that text through splitInternalLines, which the history read
 * runs on every assistant message (src/core/history-parse.ts). 2026-12-16: the wrapper-pair drop took
 * `<walnut-ask-answer>` out and every Ask here card waited for its answer. Also a ratchet: every
 * paired Walnut tag the web client's code matches by its closing tag is on the list. Invented data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { splitInternalLines } from '../../src/lib/internal-lines.js'
import { CLIENT_READ_TAGS } from '../../src/lib/thread-line-patterns.js'

const ROOT = path.resolve(__dirname, '../..')

describe('a tag a client reads stays in the served text', () => {
  for (const tag of CLIENT_READ_TAGS) {
    const open = `<${tag} thread="1" name="Seed order">`
    const close = `</${tag}>`
    it(`${tag}: alone around its words, at the reply's end`, () => {
      const out = splitInternalLines(`Here is the answer.\n\n${open}\nThe seed order has three packets.\n${close}\n`)
      expect(out.text).toContain(open)
      expect(out.text).toContain(close)
      expect(out.hidden ?? '').not.toContain(tag)
    })
    it(`${tag}: beside a thread block that goes`, () => {
      const text = `${open}\nThe beds are dug.\n${close}\n\nThreads:\n- th-00000000ab01 answered`
      const out = splitInternalLines(text)
      expect(out.text).toContain(open)
      expect(out.text).toContain(close)
    })
  }
})

/** Every file of the web client, its code lines only (comment lines left out). */
function webCode(): Array<{ file: string; line: string }> {
  const out: Array<{ file: string; line: string }> = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(ts|tsx|js)$/.test(e.name)) {
        for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
          const t = line.trim()
          if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) continue
          out.push({ file: path.relative(ROOT, p), line })
        }
      }
    }
  }
  walk(path.join(ROOT, 'web/src'))
  return out
}

describe('ratchet: the paired tags the web client matches are all on the list', () => {
  it('every closing walnut tag in web code is a CLIENT_READ_TAGS entry', () => {
    const found = new Set<string>()
    for (const { line } of webCode()) for (const m of line.matchAll(/<\\?\/(walnut-[a-z0-9-]+)/g)) found.add(m[1])
    expect(found.size).toBeGreaterThan(0)
    const missing = [...found].filter((t) => !(CLIENT_READ_TAGS as readonly string[]).includes(t))
    expect(missing, 'a paired tag the client reads: add it to CLIENT_READ_TAGS so splitInternalLines keeps it').toEqual([])
  })
})
