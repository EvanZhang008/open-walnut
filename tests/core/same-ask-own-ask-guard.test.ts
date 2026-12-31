/**
 * A task's own Needs you ask is one of the places a decision is put before the user, so every other
 * place a new ask can go is checked against it too: a tree check that leaves the writer's own ask out
 * lets a decision letter repeat it in other words, and one decision shows twice. Each outlet of
 * refuseSameAsk is listed here with how it meets the task's own ask, so a new outlet fails until its
 * handling is stated.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ownShownAsk } from '../../src/core/same-ask-tree.js'
import { exactWords } from '../../src/core/same-ask.js'

const src = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../src', f), 'utf8')
const NOW = Date.parse('2026-11-30T12:00:00Z')
const at = (min: number) => new Date(NOW + min * 60_000).toISOString()

describe('every outlet of a new ask meets the task\'s own Needs you ask', () => {
  it('each outlet is listed with how it is handled', () => {
    const union = /export type AskOutlet = ([^;]+);/.exec(src('core/same-ask.ts'))![1]!
    const outlets = [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
    const HANDLED: Record<string, string> = {
      letter: 'a decision letter from a task whose own status asks the user is refused, whatever its words (ownAskNow)',
      choice: 'a Board choice is a decision of its own with an id of its own: beside the task\'s own ask both show, its words are never compared',
      report: 'the report IS the task\'s own ask: one with its id, or its very words, takes its place, and any other waits beside it on a card (org/ask-beside-ask.ts); one beside a card of its own that waits on him is written as it is, and both show unless the task names that card (same_as)',
    }
    expect(outlets, 'a new AskOutlet: say here how it meets the writer\'s own Needs you ask').toEqual(Object.keys(HANDLED).sort())
    const body = src('core/same-ask-tree.ts')
    const fn = body.slice(body.indexOf('export async function refuseSameAsk'), body.indexOf('export function ownShownAsk('))
    expect(fn).toMatch(/what === 'letter' && self \? await ownAskNow\(self\) : null/)
  })

  it('every caller names an outlet of the list', () => {
    const callers = ['human-inbox/letter-ops.ts', 'boards/choice-same-ask.ts', 'sessions/report-set.ts']
    const named = callers.flatMap((f) => [...src(`core/${f}`).matchAll(/refuseSameAsk\([^,]+,[^,]+,\s*'([a-z]+)'/g)].map((m) => m[1]))
    expect(new Set(named)).toEqual(new Set(['letter', 'choice', 'report']))
  })

  it('reads the ask the task shows now, or the report the sync has not derived yet', () => {
    const report = { state: 'needs' as const, ask: 'Send me the spring seed list', at: at(0) }
    expect(ownShownAsk({ phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'needs', source: 'session', ask: 'Send me the seed list', at: at(-5) } } as never)).toBe('Send me the seed list')
    expect(ownShownAsk({ phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'working', at: at(-5) }, status_report: report } as never)).toBe(report.ask)
    // Shown elsewhere (folded, answered above) or snoozed: it reads Waiting, nothing of its own on his list.
    expect(ownShownAsk({ phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'waiting', kind: 'task', at: at(0) }, status_report: report } as never)).toBeNull()
    expect(ownShownAsk({ phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'waiting', snoozed: { until: at(600) }, at: at(-5) }, status_report: report } as never)).toBeNull()
    // A turn runs (the stored status says Working, the moment a session sends a letter): its ask still
    // stands and comes back at the turn's end, unless the person wrote since or it was answered above.
    const working = { state: 'working' as const, at: report.at }
    expect(ownShownAsk({ phase: 'IN_PROGRESS', status: 'in_progress', user_status: working, status_report: report } as never)).toBe(report.ask)
    expect(ownShownAsk({ phase: 'IN_PROGRESS', status: 'in_progress', user_status: working, status_report: report } as never, { personAt: at(1) })).toBeNull()
    const answer = { key: exactWords(report.ask), ask: report.ask, text: 'Skip the list today', by: 'lead', byTitle: 'Lead', at: at(1) }
    expect(ownShownAsk({ phase: 'IN_PROGRESS', status: 'in_progress', user_status: working, status_report: report, ask_answered: answer } as never, { nowMs: NOW + 120_000 })).toBeNull()
    // Main, a VP or a lead never reads Needs you for its own ask: it sends its decision letters.
    expect(ownShownAsk({ phase: 'IN_PROGRESS', status: 'in_progress', org_role: 'lead', user_status: working, status_report: report } as never)).toBeNull()
    // A letter or a Board choice is Walnut's record, checked on its own path; a finished task asks nothing.
    expect(ownShownAsk({ phase: 'NEED_ACTION', status: 'todo', user_status: { state: 'needs', source: 'letter', ask: 'Pick one', at: at(0) } } as never)).toBeNull()
    expect(ownShownAsk({ phase: 'COMPLETE', status: 'done', user_status: { state: 'needs', source: 'session', ask: 'Send me the seed list' } } as never)).toBeNull()
  })
})
