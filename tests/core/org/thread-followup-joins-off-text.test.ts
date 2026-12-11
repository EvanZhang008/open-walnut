/**
 * threads_followup_joins is off by default, and off it changes no text a session reads: every op's
 * description and argument description, the Walnut skill's op table and the always-loaded Threads
 * rules carry none of the switch's own wording. That wording lives only where the switch picks it:
 * the Threads rule block (thread-rules.ts ONE_MATTER_*_RULE_JOINS) and the line told after a join
 * (thread-followup-joins.ts joinedWords).
 *
 * 2026-12-11, review r2 B1: thread_update's branch_of description was reworded for the switch ("A
 * separate piece of work ..., with separate_reason") for every session, the switch off too, while
 * separate_reason's own description still read "after 409 other_open_asks or same_subject". A tool's
 * text has no per-switch form, so a NEW switch's wording reaching any op fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-followup-joins-off-text'))

import { listOps } from '../../../src/ops/index.js'
import { UNDER_ASKS } from '../../../src/core/org/thread-asks.js'
import { ONE_MATTER_OP_RULE, ONE_MATTER_OP_RULE_JOINS, ONE_MATTER_OP_RULE_UNDER, ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_TAG_RULE_UNDER, THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { joinedWords } from '../../../src/core/org/thread-followup-joins.js'

/** Words only the switch's on text says: each is checked to be in that text, so the list cannot go stale. */
const ON_ONLY = ['under="th-..." apart=', 'branch_of, separate_reason', `only ${UNDER_ASKS} goes under`, 'separate piece of work', 'with separate_reason']
const ON_TEXT = [ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_OP_RULE_JOINS, joinedWords({ id: 'th-0a0a0a0a0a01', messages: [] }, { id: 'th-0a0a0a0a0a02', title: 'Beech hedge' })].join('\n')

/** Every description an op shows a session: its own and each argument's. */
function opTexts(): Array<{ where: string; text: string }> {
  return listOps({ includeDeprecated: true }).flatMap((op) => [
    { where: op.name, text: op.description },
    ...Object.entries(op.input).map(([k, v]) => ({ where: `${op.name}.${k}`, text: v.description ?? '' })),
  ])
}

describe('threads_followup_joins off: the text every session reads is as before the switch', () => {
  it('the switch\'s own words are all in its on text', () => {
    for (const w of ON_ONLY) expect(ON_TEXT, w).toContain(w)
  })

  it('no op description, no argument description and no row of the Walnut skill says them', () => {
    const skill = fs.readFileSync(path.resolve('src/data/skills/walnut/SKILL.md'), 'utf8')
    const hits = [...opTexts(), { where: 'SKILL.md', text: skill }].flatMap(({ where, text }) => ON_ONLY.filter((w) => text.includes(w)).map((w) => `${where}: ${w}`))
    expect(hits).toEqual([])
  })

  it('thread_update and thread_create describe branch_of with one text (the switch has no tool text of its own)', () => {
    const arg = (name: string) => listOps().find((o) => o.name === name)?.input.branch_of?.description
    expect(arg('thread_update')).toBeTruthy()
    expect(arg('thread_update')).toBe(arg('thread_create'))
  })

  it('the always-loaded rules the switch off picks say none of them', () => {
    const off = [ONE_MATTER_TAG_RULE, ONE_MATTER_OP_RULE, ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_OP_RULE_UNDER, THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE].join('\n')
    expect(ON_ONLY.filter((w) => off.includes(w))).toEqual([])
  })
})
