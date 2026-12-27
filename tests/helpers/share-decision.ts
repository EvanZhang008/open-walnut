/**
 * Makes cards ask him ONE decision the way the product knows it: by one decision id each holds for certain, never by equal words
 * (src/core/org/answered-twins.ts asksWhatHeSaid). Import it after the test file mocked constants.ts.
 */
import { expect } from 'vitest'
import { decisionsAsked } from '../../src/core/org/ask-alike.js'
import { markThreadDecision } from '../../src/core/org/thread-report-ask.js'
import { readThreads } from '../../src/core/org/threads-store.js'

/** A card: its task, and its own id. */
export type CardAt = readonly [task: string, card: string]

/** The decision id that card asks him under: of what it waits on him for itself, else the last it asked, else of its task's report's question it shows. */
export async function decisionOf([task, card]: CardAt): Promise<string> {
  const t = (await readThreads(task)).threads.find((x) => x.id === card)!
  const id = decisionsAsked(t)[0]?.askId ?? t.askId ?? t.reportAsk?.id
  expect(id, `${card} asks under a decision id`).toMatch(/^ask-/)
  return id!
}

/** Each card after the first holds the first one's decision id, by the one writer Walnut has for it. */
export async function shareDecision(first: CardAt, ...others: readonly CardAt[]): Promise<void> {
  const decision = await decisionOf(first)
  for (const [task, card] of others) expect(await markThreadDecision(task, card, decision, 'certain'), `${card} takes the decision id`).toBe(true)
}
