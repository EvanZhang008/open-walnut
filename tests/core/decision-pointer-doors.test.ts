/**
 * A report's `same_as` becomes a stored pointer in one place (src/core/decision-owner.ts), so a new
 * door cannot skip the card form (`th-...`), the letter form (`lt-...`) or the refusal that says what to pass instead.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
const where = (re: RegExp) => files(SRC).filter((f) => re.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f)).sort()

describe('the doors of a same-decision pointer', () => {
  it('both doors a session has go through the one resolver', () => {
    expect(where(/\bbindDecisionOwnerNow\(/)).toEqual(['core/decision-owner.ts', 'core/sessions/report-set.ts', 'core/sessions/status-question.ts'])
    // The pure half is the resolver's own: a door calling it would read no card.
    expect(where(/\bbindDecisionOwner\(/)).toEqual(['core/decision-owner.ts'])
  })

  it('nothing else makes a stored pointer', () => {
    // decision-twins.ts: a report that names by its id the decision a card of the task above or below asks him already.
    expect(where(/\bpointerTo\(/)).toEqual(['core/decision-owner.ts', 'core/org/card-pointer.ts', 'core/sessions/decision-twins.ts'])
    // report-set.ts also marks the pointer it holds as told (markCardAnswerTold); status-question.ts only drops one, and pointer-follows.ts where its card came to the task itself.
    expect(where(/\bdecision_owner:/)).toEqual(['core/decision-owner.ts', 'core/sessions/decision-twins.ts', 'core/sessions/pointer-follows.ts', 'core/sessions/report-set.ts', 'core/sessions/status-question.ts'])
  })

  it('a place is refused for being outside the tree only after the card was asked whether the task is on it', () => {
    // The user's request may come to one team and be done by another: each reader of the tree's reach says what it does with a card there.
    const src = fs.readFileSync(path.join(SRC, 'core/decision-owner.ts'), 'utf8')
    const parts = src.split(/^(?=(?:export )?(?:async )?function |(?:export )?const )/m).filter((p) => /\breachOf\(/.test(p) && !p.startsWith('function reachOf'))
    expect(parts.map((p) => /(?:function|const) (\w+)/.exec(p)![1])).toEqual(['resolveDecisionOwner', 'cardInReach', 'unboundPlace'])
    for (const p of parts) expect(p, p.slice(0, 60)).toMatch(/\b(cardsFor|otherTeamCard)\(/)
  })

  it('the clock tries an answered pointer again until its note went', () => {
    expect(where(/\brunCardAnswers\(/)).toEqual(['core/sessions/card-answered.ts', 'core/sessions/needs-recheck.ts'])
    expect(where(/\brunLetterEnds\(/)).toEqual(['core/sessions/letter-answered.ts', 'core/sessions/needs-recheck.ts'])
  })
})
