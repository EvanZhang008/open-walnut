/**
 * What the per-turn hints and the thread check say about parents (experiment threads_layers). The
 * always-loaded prompt says nothing of them: AGENT_OPENS_TAG_RULE is its one rule on whose thread a
 * message is. The three ways are named in one set of words (thread-asks.ts) by the thread check's judge
 * and repeat notice, and docs/reference/threads.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { followUpJoinsFlag, threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { APART_ASKS, APART_EG, JOIN_ASKS, JOIN_EG, UNDER_ASKS, UNDER_EG } from '../../../src/core/org/thread-asks.js'
import { judgeInput, type RepeatCandidate } from '../../../src/core/org/thread-audit-rules.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { createdAnswer } from '../../../src/core/org/threads-held.js'
import { threadHintText } from '../../../src/core/org/thread-capture.js'

afterEach(() => { threadsLayersFlag.forget(); followUpJoinsFlag.forget() })

describe('his follow-ups join (threads_followup_joins): the per-turn hints name separate_reason with a branch_of', () => {
  const at = '2026-12-02T09:00:00.000Z'
  const card = (id: string, title: string, more: Partial<OrgThread> = {}) => ({ id, title, state: 'answered', createdAt: at, updatedAt: at, messages: [], ...more }) as unknown as OrgThread
  const bean = card('th-bbbbbbbbbbb1', 'Bean poles')
  const his = card('th-bbbbbbbbbbb2', 'Pole height', { state: 'working', messages: [{ id: 'tm-bbbbbbbbbbb3', text: 'How tall should the bean poles be?', via: 'chat', at }] } as Partial<OrgThread>)
  /** Each of the two hints as a session reads it now (review r3, M2: they still taught a bare branch_of). */
  const hints = () => ({
    created: createdAnswer(his.id, [{ id: bean.id, title: bean.title, state: 'answered', updatedAt: at }])!.same_matter,
    capture: threadHintText({ threadId: his.id, title: his.title, created: true, followUp: false, duplicate: false, open: [{ id: bean.id, title: bean.title, state: 'answered' }], closed: [] }),
  })
  /** Main's words of each (trunk, before threads_followup_joins), byte for byte. */
  const MAIN = {
    created: `If it is a separate question of one: thread_update {"id":"${his.id}","branch_of":"<that id>"}.`,
    capture: 'a separate question of one: branch_of',
  }
  const ON = {
    created: `If it is a separate piece of work of one: thread_update {"id":"${his.id}","branch_of":"<that id>","separate_reason":"<why>"}.`,
    capture: 'a separate piece of work of one: branch_of with separate_reason',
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

describe('every door names the three ways alike', () => {
  const t = (id: string, title: string) => ({ id, title, state: 'answered', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z', messages: [] }) as unknown as OrgThread
  const doors = (): Record<string, string> => {
    threadsLayersFlag.set(true)
    const pair = { key: 'k', a: { thread: t('th-aaaaaaaaaaa1', 'Keel coats'), taskId: 'n' }, b: { thread: t('th-aaaaaaaaaaa2', 'Hull paint'), taskId: 'n' }, why: 'meaning', score: 0 } as RepeatCandidate
    return {
      'thread check judge': judgeInput([pair], 'M', { branch: true }),
      'docs/reference/threads.md': fs.readFileSync(path.resolve(import.meta.dirname, '../../../docs/reference/threads.md'), 'utf8'),
    }
  }

  it('each names every class with the same words and the same example', () => {
    for (const [door, text] of Object.entries(doors())) {
      for (const words of [JOIN_ASKS, UNDER_ASKS, APART_ASKS, JOIN_EG, UNDER_EG, APART_EG]) expect(text, `${door}: ${words}`).toContain(words)
    }
  })

  it('the judge\'s SAME is word for word what it was; BRANCH is carved out of DIFFERENT only', () => {
    const pair = { key: 'k', a: { thread: t('th-aaaaaaaaaaa1', 'A'), taskId: 'n' }, b: { thread: t('th-aaaaaaaaaaa2', 'B'), taskId: 'n' }, why: 'meaning', score: 0 } as RepeatCandidate
    const was = 'For each numbered pair below, decide whether both cards are about the SAME subject (one matter told twice, so the user would want one card), DIFFERENT subjects (separate matters, even in one product or area, or two steps the user decides apart), or UNSURE'
    const three = judgeInput([pair], 'M')
    const four = judgeInput([pair], 'M', { branch: true })
    expect(three).toContain(`${was}.`)
    expect(four).toContain(`${was};`)
    expect(four).toMatch(/of DIFFERENT pairs, answer BRANCH/)
  })
})
