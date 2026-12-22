/**
 * The parts of a choice card fixtures share (tests/helpers/choice-card.ts) pass every door a card reaches the
 * user through (src/core/org/ask-choice.ts). 2026-12-22: the choice rule landed with only its own unit fixtures
 * fixed and turned main red in e2e, browser and web suites whose cards had no buttons or no word on what a
 * pick starts. When a check tightens, this file fails first and names the helper part to change, before
 * every fixture built from it does. Invented data.
 */
import { describe, it, expect } from 'vitest'
import { askClarityRefusal, turnEndAskRefusal } from '../../../src/core/org/ask-clarity.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { emptyThreads, fileMessage, openThread, updateThread } from '../../../src/core/org/threads-model.js'
import { AFTER_PICK, choiceOptions, reportAskOptions, withAfterPick } from '../../helpers/choice-card.js'

const Q = 'Which bed do the squash of row 4 go in: the south bed or the east bed?'
const BODY = 'Both beds were dug this week; the south one gets two more hours of sun, the east one is closer to the tap.'
const KIND = { user_kind: 'user_own', user_kind_why: 'it is his own garden' } as const
const LABEL_SETS: string[][] = [[], ['South bed', 'East bed'], ['Yes', 'No'], ['Plan A', 'Plan B', 'Not now'], ['Ship it', 'Wait for the fix']]

describe('the shared choice-card parts pass every door', () => {
  it.each(LABEL_SETS.map((l) => [l.join(' / ') || '(default labels)', l]))('options for %s: buttons with what each tap starts', (_name, labels) => {
    const opts = choiceOptions(...(labels as string[]))
    expect(opts[0].recommended).toBe(true)
    expect(askClarityRefusal(Q, BODY, opts.map((o) => o.label), '', { standalone: true, choices: opts })).toBeNull()
    expect(userKindVerdict({ ...KIND, subject: Q, detail: BODY, labels: opts.map((o) => o.label), choices: opts }).ok).toBe(true)
    expect(turnEndAskRefusal({ state: 'needs', ask: Q, ask_more: BODY, ...KIND, ask_options: reportAskOptions(...(labels as string[])) })).toBeNull()
    const opened = openThread(emptyThreads('lead-1'), { title: 'Squash bed', text: BODY, from: 'node', state: 'needs', reply: Q, options: opts, ...KIND }, 'task:lead-1', '2026-12-22T00:00:00.000Z')
    expect(opened.thread.state).toBe('needs')
    const moved = fileMessage(emptyThreads('lead-1'), { text: 'Where do the squash of row 4 go?', via: 'chat', at: '2026-12-22T00:00:00.000Z' })
    expect(updateThread(moved.file, moved.thread.id, { state: 'needs', ask: Q, reply: BODY, options: opts, ...KIND }, 'task:lead-1', '2026-12-22T00:01:00.000Z').thread.state).toBe('needs')
  })

  it('bare-name buttons pass once the card carries the after-pick line', () => {
    const bare = [{ label: 'South bed' }, { label: 'East bed' }]
    expect(askClarityRefusal(Q, BODY, bare.map((o) => o.label), '', { standalone: true, choices: bare })).toMatch(/does not say what happens after they pick/)
    expect(askClarityRefusal(Q, withAfterPick(BODY), bare.map((o) => o.label), '', { standalone: true, choices: bare })).toBeNull()
    expect(withAfterPick(BODY).endsWith(AFTER_PICK)).toBe(true)
  })
})
