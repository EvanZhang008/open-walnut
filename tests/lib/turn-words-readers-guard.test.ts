/**
 * Every reader of a turn's words for a card joins them by the one rule (src/lib/card-turn.ts
 * joinTurnWords; 2026-12-06: the turn-end write let the later message win for a thread two messages
 * spoke for, and a card kept only a few added sentences while the answer was on no card).
 *
 * A reader is a source file that reads a turn's messages one by one for their card lines: it calls
 * readCardTurn, or takes each message's lines (`(readonly CardTag[])[]`). Each one must join a
 * thread's words through the rule (withTurnParts, turnWordsOf, turnPiecesOf or joinTurnWords), or be
 * listed below with why it needs none. A new reader that picks one message's words by itself fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIRS = ['src', 'web/src']
const READS = [/\breadCardTurn\(/u, /\(readonly CardTag\[\]\)\[\]/u]
const RULE = /\b(?:withTurnParts|turnWordsOf|turnPiecesOf|joinTurnWords)\b/u

/** Readers that need no join, each with why. */
const EXEMPT: Record<string, string> = {
  'src/lib/card-turn.ts': 'it is the rule: readCardTurn reads the messages, joinTurnWords joins them',
}

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...files(rel)) }
    else if (/\.(ts|tsx)$/u.test(e.name) && !/\.d\.ts$/u.test(e.name)) out.push(rel)
  }
  return out
}

const readers = DIRS.flatMap(files).filter((f) => READS.some((r) => r.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))))

describe('the readers of a turn\'s words for a card', () => {
  it('are found where they are known to be (the scan works)', () => {
    for (const known of ['src/lib/card-stream.ts', 'src/core/org/reply-card.ts', 'src/core/org/reply-card-earlier.ts', 'src/core/org/reply-part-answers.ts']) expect(readers).toContain(known)
  })

  it('each joins a thread\'s words by the turn\'s rule, or is listed with why not', () => {
    const lost = readers.filter((f) => !EXEMPT[f] && !RULE.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(lost, 'a reader that picks one message\'s words by itself: join them with lib/card-turn.ts withTurnParts or turnWordsOf').toEqual([])
  })

  it('lists no file that is no reader any more', () => {
    for (const f of Object.keys(EXEMPT)) expect(readers, f).toContain(f)
  })
})
