/**
 * What the per-turn hints say about parents (experiment threads_layers). The always-loaded prompt
 * says nothing of them: AGENT_OPENS_TAG_RULE is its one rule on whose thread a message is.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { followUpJoinsFlag, threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { createdAnswer } from '../../../src/core/org/threads-held.js'

afterEach(() => { threadsLayersFlag.forget(); followUpJoinsFlag.forget() })

describe('his follow-ups join (threads_followup_joins): the per-turn hints name separate_reason with a branch_of', () => {
  const at = '2026-12-02T09:00:00.000Z'
  const card = (id: string, title: string, more: Partial<OrgThread> = {}) => ({ id, title, state: 'answered', createdAt: at, updatedAt: at, messages: [], ...more }) as unknown as OrgThread
  const bean = card('th-bbbbbbbbbbb1', 'Bean poles')
  const his = card('th-bbbbbbbbbbb2', 'Pole height', { state: 'working', messages: [{ id: 'tm-bbbbbbbbbbb3', text: 'How tall should the bean poles be?', via: 'chat', at }] } as Partial<OrgThread>)
  /** Each of the two hints as a session reads it now (review r3, M2: they still taught a bare branch_of). */
  const hints = () => ({
    created: createdAnswer(his.id, [{ id: bean.id, title: bean.title, state: 'answered', updatedAt: at }])!.same_matter,
  })
  /** Main's words of each (trunk, before threads_followup_joins), byte for byte. */
  const MAIN = {
    created: `If it is a separate question of one: thread_update {"id":"${his.id}","branch_of":"<that id>"}.`,
  }
  const ON = {
    created: `If it is a separate piece of work of one: thread_update {"id":"${his.id}","branch_of":"<that id>","separate_reason":"<why>"}.`,
  }
  it('off: each says main\'s words; on: each names separate_reason, every other word as off', () => {
    threadsLayersFlag.set(true)
    const off = hints()
    for (const k of Object.keys(MAIN) as Array<keyof typeof MAIN>) expect(off[k], k).toContain(MAIN[k])
    followUpJoinsFlag.set(true)
    const on = hints()
    for (const k of Object.keys(ON) as Array<keyof typeof ON>) {
      expect(on[k], k).toContain('separate_reason')
      expect(on[k], k).toBe(off[k].replace(MAIN[k], ON[k]))
    }
  })
})
