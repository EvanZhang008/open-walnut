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
import { splitInternalLines, stripInternalLines } from '../../src/lib/internal-lines.js'
import { CLIENT_READ_TAGS } from '../../src/lib/thread-line-patterns.js'
import { NO_ACTION_TAG, stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { readAboutTag, stripAboutTag } from '../../src/core/org/message-about.js'
import { parseAskAnswers } from '../../web/src/utils/ask-answer.js'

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

/**
 * The class, every strip path at once (2026-12-17: the Ask here card of session-thread-card.spec.ts read
 * Waiting after its answer while the history read dropped the tag): whatever strips Walnut's lines for
 * display, a reply's tie to its question survives it. Paths: the history read (splitInternalLines, then
 * the about tag read off), the chat's draw (stripTurnMarker, streaming or saved) and the bare strip
 * with the kept wrappers dropped or kept, each with the thread list hidden or shown. Shapes: no about
 * tag, one on a line, one over several lines, beside a thread block, a wrapper pair with words after
 * it, the turn marker. Each listed tag keeps both its lines; the ask answer still names its question and
 * holds its words (web/src/utils/ask-answer.ts); a `[Qn]` reply still opens with its tag.
 */
describe('a reply keeps its tie to its question through every strip path', () => {
  const paths: Record<string, (text: string) => string> = {}
  for (const listHidden of [false, true]) {
    paths[`history read, list hidden ${listHidden}`] = (t) => readAboutTag(splitInternalLines(t, listHidden).text).text
    for (const streaming of [false, true]) {
      paths[`chat draw, streaming ${streaming}, list hidden ${listHidden}`] = (t) => stripTurnMarker(t, streaming, listHidden)
      for (const kept of ['keep', 'drop'] as const) {
        paths[`strip, streaming ${streaming}, list hidden ${listHidden}, kept wrappers ${kept}`] = (t) =>
          stripAboutTag(stripInternalLines(t, streaming, { listHidden, keptBlockWrappers: kept }), streaming)
      }
    }
  }
  const after: Record<string, string> = {
    'nothing': '',
    'an about tag on one line': '\n\n<walnut-about tasks="t-garden01"/>',
    'an about tag over several lines': '\n\n<walnut-about\n  tasks="t-garden01"\n/>',
    'a thread block': '\n\nThreads:\n- th-00000000ab01 answered',
    'a wrapper pair with words after it': '\n\n<walnut-turn-status>\nThe beds are dug.\n</walnut-turn-status>\nThe hose is coiled.',
    'the turn marker': `\n\n${NO_ACTION_TAG}`,
  }
  const before: Record<string, string> = {
    'nothing': '',
    'words': 'Here is the answer.\n\n',
    'a wrapper pair': '<walnut-turn-status>\nSeeds sorted.\n</walnut-turn-status>\n',
  }
  const shapes = (body: string) => Object.entries(before).flatMap(([b, head]) =>
    Object.entries(after).map(([a, tail]) => ({ shape: `${b} before, ${a} after`, text: `${head}${body}${tail}` })))

  for (const [name, strip] of Object.entries(paths)) {
    it(`${name}: every listed tag keeps both its lines`, () => {
      const lost: string[] = []
      for (const tag of CLIENT_READ_TAGS) {
        const open = `<${tag} thread="3" name="Which bed first">`
        for (const { shape, text } of shapes(`${open}\nPlant the beans by the fence.\n</${tag}>`)) {
          const out = strip(text)
          if (!out.includes(open) || !out.includes(`</${tag}>`)) lost.push(`${tag}, ${shape}: ${JSON.stringify(out)}`)
        }
      }
      expect(lost).toEqual([])
    })
    it(`${name}: the ask answer still names its question and holds its words`, () => {
      const lost: string[] = []
      for (const { shape, text } of shapes('<walnut-ask-answer thread="3" name="Which bed first">\nPlant the beans by the fence.\n</walnut-ask-answer>')) {
        const parts = parseAskAnswers(strip(text))
        if (!parts.some((p) => p.thread === '3' && p.name === 'Which bed first' && p.text.includes('Plant the beans'))) lost.push(shape)
      }
      expect(lost).toEqual([])
    })
    it(`${name}: a [Qn] reply still opens with its tag`, () => {
      // The tag opens the reply, so only the shapes with nothing before it.
      const lost = shapes('[Q3]\nPlant the beans by the fence.')
        .filter(({ shape, text }) => shape.startsWith('nothing before') && !/^\s*\[Q3\]/.test(strip(text))).map(({ shape }) => shape)
      expect(lost).toEqual([])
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
