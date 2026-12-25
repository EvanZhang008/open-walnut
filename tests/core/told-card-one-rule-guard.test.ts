/**
 * Whether a note Walnut writes may tell a task the words of a card is asked in one place
 * (src/core/sessions/card-end.ts mayBeTold, mayBeToldIn), read from the SOURCE.
 *
 * 2026-12-25: each note asked the rule of the private mark itself (ask-repeat.ts privacyAllows). That mark
 * says a task is not sent to the service its project syncs to, never that the tasks beside it may not
 * read it, so a lead's own team was told of its cards by ids alone. The team's half of the rule is in the
 * one helper: a note that asks privacyAllows itself lacks it, and fails here until it calls the helper
 * or is listed with why it is no note about a card.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? srcFiles(rel) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [rel] : []
  })
}
/** Code without comments, so a mention in a doc line is no call. */
const code = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const callsIn = (rel: string) => code(rel).match(/\bprivacyAllows\(/g)?.length ?? 0
const FILES = [...srcFiles('src/core/sessions'), 'src/core/decision-owner.ts']

/** The files that call privacyAllows, how often, and why each call is no note about a card. */
const CALLS: Record<string, { calls: number; why: string }> = {
  'src/core/sessions/card-end.ts': { calls: 1, why: 'the one rule itself (mayBeToldIn)' },
  'src/core/sessions/letter-pointer.ts': { calls: 1, why: 'a letter, which no task holds: whether a task may leave its decision to it' },
  'src/core/sessions/owner-reask.ts': { calls: 2, why: 'which asks the pass may read against each other, before a model reads them (readableOf, readMoved): no words go to a task' },
}

describe('whether a note may tell a task a card is asked in one place', () => {
  it('nothing else in the notes asks the rule of the private mark itself', () => {
    const found = Object.fromEntries(FILES.map((f) => [f, callsIn(f)] as const).filter(([, n]) => n))
    expect(found, 'a new call of privacyAllows: a note asks card-end.ts mayBeTold (or mayBeToldIn) instead; anything else is listed in CALLS with why')
      .toEqual(Object.fromEntries(Object.entries(CALLS).map(([f, c]) => [f, c.calls])))
  })

  it('nor takes it under another name', () => {
    expect(FILES.filter((f) => /\bprivacyAllows\s*(as\b|:)/.test(code(f)))).toEqual([])
  })

  it('every writer of a note about a card asks the one rule', () => {
    const asks = FILES.filter((f) => /\bmayBeTold(In)?\(/.test(code(f))).sort()
    expect(asks).toEqual([
      'src/core/decision-owner.ts',
      ...['card-answered', 'card-end', 'owner-reask', 'pick-follow', 'standing-asks', 'standing-pointer'].map((f) => `src/core/sessions/${f}.ts`),
    ])
  })
})
