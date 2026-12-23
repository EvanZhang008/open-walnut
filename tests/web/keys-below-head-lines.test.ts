/**
 * Every quiet line a card can draw between its head and its messages stands on the name's own left line
 * (threads_keys_below; 2026-12-23: "Nothing new from ..." was left out of the rule and stood 5 px off).
 * A new line there has to be in the one rule that places them (web/src/styles/thread-keys-below.css).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const src = (f: string) => readFileSync(join(__dirname, '../../web/src', f), 'utf8')

it('the rule that places the lines under the name names every one of them', () => {
  const card = src('components/org/OrgThreads.tsx')
  const from = card.indexOf('<ThreadIdMark id={t.id} node={owner?.id} />')
  const part = card.slice(from, card.indexOf('<CardDecisionBoxes', from))
  const lines = [...part.matchAll(/<p className="([\w-]+)/g)].map((m) => m[1]!)
  expect(lines.length).toBeGreaterThanOrEqual(4)
  const rule = src('styles/thread-keys-below.css').match(/\.org-thread\.is-keys-below > :is\((\.org-thread-id[^)]*)\)/)![1]!.split(/,\s*/)
  expect(lines.filter((c) => !rule.includes(`.${c}`))).toEqual([])
})
