/**
 * Guard: which message the words a card keeps outside one are is a record (src/core/org/which-message.ts), so no reader finds it out by comparing texts.
 * The comparing rules of before are in which-message-words.ts for the cards that name nothing yet; only the file that names them asks it, and the
 * step that gave older cards their read marks, which judges as it did. The field itself is read and written in two files.
 */
import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const files = execFileSync('git', ['ls-files', 'src', 'web/src'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && fs.existsSync(path.join(ROOT, f)))
const source = new Map(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]))
const naming = (what: RegExp): string[] => [...source].filter(([, s]) => what.test(s)).map(([f]) => f).sort()

it('the comparing rules of before are asked only where a card is named', () => {
  expect(naming(/from '[^']*\/which-message-words(\.js)?'/)).toEqual(['src/core/org/thread-old-reads.ts', 'src/core/org/which-message-name.ts'])
})

it('the field is made in its own file, and other files hand it on whole', () => {
  // A record written by hand would name words it was never of.
  expect(naming(/whichMessage: \{(?! \.\.\.)/)).toEqual([])
  expect(naming(/\bwhichMessage\??\.ids\b/)).toEqual(['src/core/org/which-message.ts'])
})
