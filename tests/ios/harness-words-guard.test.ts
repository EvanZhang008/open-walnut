/**
 * A UI test that opens one of the app's built-in harnesses (`--timeline-harness-…`) waits for words
 * the app's own fixture shows. The two are in different files, so new example words in the fixture
 * alone leave the test waiting 30 s for a sentence nothing shows, and only a simulator run says so,
 * hours later. Here: every sentence such a test looks for is in the app's sources.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const IOS = path.resolve(import.meta.dirname, '../../ios-native')
const UI_TESTS = path.join(IOS, 'WalnutUITests')

const swiftIn = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const at = path.join(dir, e.name)
  if (e.isDirectory()) return swiftIn(at)
  return e.name.endsWith('.swift') ? [at] : []
})

/** The sentences (two words or more, nothing filled in) a test looks for on the screen. */
function wordsLookedFor(src: string): Array<{ line: number; words: string }> {
  const found: Array<{ line: number; words: string }> = []
  const shapes = /(?:CONTAINS|BEGINSWITH|ENDSWITH|==)(?:\[c\])? '([^'%\\]+)'|\.(?:staticTexts|buttons|textViews|otherElements|links)\["([^"\\]+)"\]/g
  for (const m of src.matchAll(shapes)) {
    const words = m[1] ?? m[2]
    if (words.trim().includes(' ')) found.push({ line: src.slice(0, m.index).split('\n').length, words })
  }
  return found
}
const opensHarness = (src: string): boolean => /"--[a-z-]*harness/.test(src)

describe('a UI test over a built-in harness looks for words the app shows', () => {
  const app = swiftIn(path.join(IOS, 'Walnut')).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  const tests = swiftIn(UI_TESTS).map((file) => ({ file, src: fs.readFileSync(file, 'utf8') })).filter((t) => opensHarness(t.src))

  it('each sentence is in the app', () => {
    const looked = tests.flatMap((t) => wordsLookedFor(t.src).map((w) => ({ ...w, file: path.basename(t.file) })))
    expect(looked.length, 'the scan reads the tests').toBeGreaterThan(4)
    expect(
      looked.filter((w) => !app.includes(w.words)).map((w) => `${w.file}:${w.line} looks for "${w.words}"`),
      'the app shows no such words: change the fixture and its test together',
    ).toEqual([])
  })

  it('finds each way a test names words, and leaves out one filled in', () => {
    const src = [
      'UITestLaunch.launch(["--timeline-harness-example"])',
      'NSPredicate(format: "value CONTAINS \'the blue kite\'")',
      'NSPredicate(format: "label BEGINSWITH[c] \'Hidden by\'")',
      'app.buttons["Show more"]',
      'NSPredicate(format: "label == %@", "a b")',
      'app.buttons["row.\\(id) x"]',
      'app.buttons["chat.send"]',
    ].join('\n')
    expect(opensHarness(src)).toBe(true)
    expect(wordsLookedFor(src)).toEqual([
      { line: 2, words: 'the blue kite' }, { line: 3, words: 'Hidden by' }, { line: 4, words: 'Show more' },
    ])
  })
})
