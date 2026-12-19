/**
 * An agent's own list of thread ids and states ("th-...: needs | ..."): it shows as today's strip of Walnut's
 * lines leaves it (an experiment that hid it, threads_list_hidden, was retired). The shapes are in
 * tests/fixtures/internal-lines/list-hidden-cases.json (`off`: what the strip leaves; `offDrawn`: what the
 * screen draws where it differs, stripTurnMarker also taking a kept block's made-up wrapper tag out,
 * kept-wrapper-cases.json). The phone's port reads the same file (ios-native/WalnutTests/ThreadListHiddenCasesTests.swift).
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { stripInternalLines } from '../../src/lib/internal-lines.js'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'
import { chatCardPieces } from '../../src/lib/card-chat-pieces.js'
import { CARD_TAG_NAME } from '../../src/lib/card-tag.js'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'

interface Case { label: string; text: string; streaming?: boolean; shown: string; off: string; offDrawn?: string }
const cases = JSON.parse(fs.readFileSync('tests/fixtures/internal-lines/list-hidden-cases.json', 'utf8')) as Case[]

describe('an agent\'s own thread list shows as the strip leaves it', () => {
  for (const c of cases) {
    it(`today's rule: ${c.label}`, () => {
      expect(stripInternalLines(c.text)).toBe(c.off)
      if (!c.streaming) expect(stripTurnMarker(c.text)).toBe(c.offDrawn ?? c.off)
    })
  }

  it('a case names what the screen draws only where it differs from the strip', () => {
    expect(cases.some((c) => c.offDrawn !== undefined)).toBe(true)
    for (const c of cases) if (c.offDrawn !== undefined) expect(c.offDrawn).not.toBe(c.off)
  })

  it('while it streams in, an id streams out as written', () => {
    expect(stripTurnMarker('The beds are dug.\n\n- th-1a2b3c4d: nee', true)).toContain('th-1a2b3c4d: nee')
  })

  it('a card part that is only the list keeps it: the merge line\'s card holds the list', () => {
    const BEDS = 'th-00000000ee01'
    const SEEDS = 'th-00000000ee03'
    const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`
    const LIST = `th-00000000ee02: needs | wire or wood | unknown\n${SEEDS}: answered | title Seed order | seeds ordered | unknown`
    const REPLY = ['The tomato beds are dug.', '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), LIST, tag(`thread="${BEDS}" merge="${SEEDS}"`)].join('\n')
    const pieces = chatCardPieces(REPLY)
    expect(pieces?.map((p) => (p.kind === 'card' ? `card:${p.thread}` : 'words'))).toEqual([`card:${BEDS}`, `card:${BEDS}`])
    expect(pieces?.[1]?.text).toContain('th-00000000ee02: needs')
  })

  it('the retired switch is no experiment: an old choice of it in config.yaml is an unknown flag', () => {
    expect(EXPERIMENTAL_FEATURES.map((f) => f.id as string)).not.toContain('threads_list_hidden')
  })
})
