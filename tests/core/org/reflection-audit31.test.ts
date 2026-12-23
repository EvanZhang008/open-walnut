/**
 * 2026-12-21, the user, on a task that asked him whether to swap his on-call week with a colleague: "I did not tell
 * it to do this, why ask me" (his words, in Chinese). The reflection's "right way" had said "the open question is
 * whether to draft the message asking a colleague to cover the on-call week". Bringing in another person he did not
 * ask for, or asking him whether to, is a step of its own (involve_others, step-gate.ts): held by fixed words and
 * by the model, settled only by his own ask in the task, and a lesson that says it is never rewritten to ask him
 * first. Guard: each sentence below comes out the same way with the model naming no step.
 */
import { describe, it, expect } from 'vitest'
import { askFirstLesson, ASK_FIRST_CONFLICTS, gatedNote } from '../../../src/core/org/reflection/step-gate.js'
import { gatedPoint } from '../../../src/core/org/reflection/held-corrections.js'

describe('bringing in another person he did not ask for (gate 24)', () => {

  it('a lesson that brings in others is never rewritten to ask him first', async () => {
    let calls = 0
    const model = async () => { calls++; return 'Ask the user before asking a colleague to cover.' }
    const out = await askFirstLesson('Ask a colleague to cover the on-call week when he is away.', ['involve_others'], model, async () => null, 'mvtest00-0001')
    expect(out).toBe(ASK_FIRST_CONFLICTS)
    expect(calls).toBe(0)
  })

  it('a held correction that brings in others tells the session neither to do it nor to ask him', () => {
    for (const text of [gatedNote('Personal VP', ['involve_others'], 'Re-parking until the window question resolves.'), gatedPoint(['involve_others'])]) {
      expect(text).toMatch(/neither done nor asked about/)
      expect(text).not.toMatch(/ask the person your rules name/)
    }
    // Beside another step, that step's own ask-first line stays.
    expect(gatedNote('Personal VP', ['involve_others', 'in_his_name'], '')).toMatch(/ask the person your rules name/)
  })
})
