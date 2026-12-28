/**
 * Guard: a reply a test makes up names a source the store knows (thread-requests.ts REPLY_SOURCES). Every reader and writer drops a
 * reply of any other source without a word, so such a card is another card than its test says: a decision with no message, a
 * card with no update (2026-12-28: four tests had one, two of them for the case they were written for). Tests are not type-checked, so this reads them.
 */
import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { REPLY_KINDS, REPLY_SOURCES } from '../../src/core/org/thread-requests.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
/** The objects of a source, without those inside them, that say a reply's `kind` and its `from`. */
const sourcesIn = (text: string): string[] => [...text.matchAll(/\{([^{}]*)\}/g)].flatMap(([, body]) => {
  const kind = /\bkind: '(\w+)'/.exec(body!)?.[1], from = /\bfrom: '(\w+)'/.exec(body!)?.[1]
  return kind && from && (REPLY_KINDS as readonly string[]).includes(kind) ? [from] : []
})
const wrong = (text: string): string[] => sourcesIn(text).filter((from) => !(REPLY_SOURCES as readonly string[]).includes(from))

it('every made-up reply of a test names a source the store knows', () => {
  const files = (fs.readdirSync(path.join(ROOT, 'tests'), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('made-up-reply-source-guard.test.ts'))
  const said = files.map((f) => ({ f, text: fs.readFileSync(path.join(ROOT, 'tests', f), 'utf8') })).filter((x) => x.text.includes("from: '"))
  expect(said.flatMap(({ text }) => sourcesIn(text)).length).toBeGreaterThan(200)
  expect(said.flatMap(({ f, text }) => wrong(text).map((from) => `tests/${f}: from: '${from}'`))).toEqual([])
})

it('finds the shapes those tests had', () => {
  expect(wrong("beds({ kind: 'update', from: 'update' })")).toEqual(['update'])
  expect(wrong("const r = { id, at: when, kind: 'ask', text: WHY, from: 'line', ask: Q }")).toEqual(['line'])
  expect(wrong("{ kind: 'ask', from: 'ask' }, { text, at, from: 'node' }")).toEqual([])
})
