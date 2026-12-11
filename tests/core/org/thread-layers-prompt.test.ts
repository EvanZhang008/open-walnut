/**
 * What a keeper of Threads reads about parents (experiment threads_layers), only while the switch is
 * on. With threads_one_matter on, ONE rule: the third way is a clause of the one-matter rule
 * (thread-rules.ts ONE_MATTER_*_RULE_UNDER), never a paragraph beside it that names "how a part works"
 * a second time (2026-12-02 review); his joining sentence is byte for byte the same on and off. Its
 * pruning example left the always-loaded rule on 2026-12-11 (the Stop hold, the judge and the repeat
 * notice still give it). In the other modes, one sentence after the rules.
 *
 * Bytes, 2026-12-02 (switch on, one-matter on): today's rule plus its 126-byte sentence (128 with the
 * paragraph break) became the rule alone, 123 bytes longer (card lines) or 118 (ops): 5 and 10 fewer.
 *
 * The three ways are named in one set of words (thread-asks.ts) by the rule, the Stop hold, the turn
 * end's judge, the thread check's repeat notice and docs/reference/threads.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ONE_MATTER_OP_RULE, ONE_MATTER_OP_RULE_JOINS, ONE_MATTER_OP_RULE_UNDER, ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_JOINS, ONE_MATTER_TAG_RULE_UNDER, THREADS_BRANCH_RULE, THREADS_BRANCH_TAG_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_BRANCH_LINE, THREADS_BRANCH_TAG_LINE } from '../../../src/core/sessions/session-context.js'
import { followUpJoinsFlag, threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { APART_ASKS, APART_EG, JOIN_ASKS, JOIN_EG, UNDER_ASKS, UNDER_EG } from '../../../src/core/org/thread-asks.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { findingLine, judgeInput, type AuditFinding, type RepeatCandidate } from '../../../src/core/org/thread-audit-rules.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { keeperPrompts } from './thread-rule-places.js'
import { createdAnswer } from '../../../src/core/org/threads-held.js'
import { threadHintText } from '../../../src/core/org/thread-capture.js'
import { answeredBeforeHimReason } from '../../../src/core/org/thread-summary-stop.js'
import { ownQuestionRefusal, setEachQuestion } from '../../../src/core/org/thread-question.js'

afterEach(() => { threadsLayersFlag.forget(); followUpJoinsFlag.forget(); setReplyTag(false); setThreadsKept(false); setOneMatter(false); setEachQuestion(false) })

/** His joining sentence (2026-11-30), as it was sent before threads_layers: never moved by it. */
const JOINING = 'In the reply that answers him, judge where his message belongs: an ask that serves an open thread\'s work (how a part '
  + 'works, a why, a number or method for it, an objection to or correction of your answer) joins it ('
/** Today's (trunk) sentence beside the rules, 126 bytes. */
const TODAY_SENTENCE = 'A thread that asks another question of an open thread\'s matter names it: branch_of "th-..." on thread_create or thread_update.'
const bytes = (s: string) => Buffer.byteLength(s)

describe('the third way in a keeper\'s prompt', () => {
  for (const tag of [false, true]) {
    it(`one-matter on: folded into its rule, one rule only, within today's bytes (${tag ? 'card lines' : 'ops'})`, () => {
      setOneMatter(true); setReplyTag(tag); setThreadsKept(tag)
      const [rule, folded] = tag ? [ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_UNDER] : [ONE_MATTER_OP_RULE, ONE_MATTER_OP_RULE_UNDER]
      const off = keeperPrompts().filter((k) => k.keeps)
      for (const k of off) { expect(k.text, k.name).toContain(rule); expect(k.text, k.name).not.toContain(folded) }
      threadsLayersFlag.set(true)
      const on = keeperPrompts().filter((k) => k.keeps)
      for (const k of on) {
        expect(k.text, k.name).toContain(folded)
        expect(k.text, k.name).not.toContain(rule)
        // No paragraph beside it: one rule names the ways.
        expect(k.text, k.name).not.toContain(THREADS_BRANCH_RULE)
        expect(k.text, k.name).not.toContain(THREADS_BRANCH_TAG_RULE)
        expect(k.text.split(JOIN_ASKS).length - 1, k.name).toBe(1)
        const before = off.find((x) => x.name === k.name)!.text
        const grew = bytes(k.text) - bytes(before)
        expect(grew, k.name).toBe(bytes(folded) - bytes(rule))
        expect(grew, k.name).toBeLessThanOrEqual(bytes(TODAY_SENTENCE))
      }
    })
  }

  it('his joining sentence is byte for byte the same on and off', () => {
    for (const [off, on] of [[ONE_MATTER_TAG_RULE, ONE_MATTER_TAG_RULE_UNDER], [ONE_MATTER_OP_RULE, ONE_MATTER_OP_RULE_UNDER]]) {
      expect(off.startsWith(JOINING)).toBe(true)
      expect(on.startsWith(JOINING)).toBe(true)
      expect(off).not.toMatch(/under|branch_of|which saw/)
      // The on form is the off form with one clause added, nothing else changed.
      const clause = on.match(/a separate question of it \([^)]*\) goes under it \([^)]*\); /)![0]
      expect(on.replace(clause, '')).toBe(off)
      expect(on).toContain('(another thing, a person, a story)')
    }
  })

  it('one-matter off: one short sentence after the rules, with the switch only', () => {
    setReplyTag(true); setThreadsKept(true)
    const off = keeperPrompts().filter((k) => k.keeps)
    for (const k of off) expect(k.text, k.name).not.toContain(THREADS_BRANCH_TAG_RULE)
    threadsLayersFlag.set(true)
    for (const k of keeperPrompts().filter((x) => x.keeps)) {
      expect(k.text, k.name).toContain(THREADS_BRANCH_TAG_RULE)
      expect(bytes(k.text) - bytes(off.find((x) => x.name === k.name)!.text), k.name).toBe(bytes(THREADS_BRANCH_TAG_LINE))
    }
    for (const line of [THREADS_BRANCH_LINE, THREADS_BRANCH_TAG_LINE]) expect(bytes(line)).toBeLessThanOrEqual(bytes(TODAY_SENTENCE) + 2)
  })
})

describe('his follow-ups join (threads_followup_joins): the under= clause names only a separate piece of work', () => {
  for (const tag of [false, true]) {
    it(`on: the reworded rule, fewer bytes than the layers rule, a running session told; off: byte for byte as before (${tag ? 'card lines' : 'ops'})`, () => {
      setOneMatter(true); setReplyTag(tag); setThreadsKept(tag); threadsLayersFlag.set(true)
      const [under, joins] = tag ? [ONE_MATTER_TAG_RULE_UNDER, ONE_MATTER_TAG_RULE_JOINS] : [ONE_MATTER_OP_RULE_UNDER, ONE_MATTER_OP_RULE_JOINS]
      const before = keeperPrompts().filter((k) => k.keeps)
      followUpJoinsFlag.set(false)
      expect(keeperPrompts().filter((k) => k.keeps)).toEqual(before)
      followUpJoinsFlag.set(true)
      const on = keeperPrompts().filter((k) => k.keeps)
      for (const k of on) {
        const was = before.find((x) => x.name === k.name)!.text
        expect(k.text, k.name).toContain(joins)
        expect(k.text, k.name).not.toContain(under)
        expect(bytes(k.text), k.name).toBeLessThanOrEqual(bytes(was))
        // A versioned block is told again: its version names the reworded words.
        const v = /\((v[0-9a-f]{8})\)/.exec(was.slice(0, was.indexOf('\n')))?.[1]
        if (v) expect(k.text, k.name).not.toContain(v)
      }
      expect(bytes(joins)).toBeLessThanOrEqual(bytes(under))
      // Only a separate piece of work goes under, and a line says why (apart=) or the op names it (separate_reason).
      expect(joins).toContain(`only ${UNDER_ASKS} goes under it`)
      expect(joins).toContain(tag ? 'under="th-..." apart="<why>"' : 'branch_of, separate_reason')
      // Every other word as the layers rule has it.
      const [was, now] = tag ? ['under="th-..."', 'under="th-..." apart="<why>"'] : ['branch_of', 'branch_of, separate_reason']
      expect(joins).toBe(under.replace(`a separate question of it (${UNDER_ASKS}) goes under it (${was}); `, `only ${UNDER_ASKS} goes under it (${now}); `))
    })
  }

  it('the Stop hold offers the line that keeps a separate piece of work under, only while it is on', () => {
    threadsLayersFlag.set(true)
    const t = (id: string, title: string) => ({ id, title, state: 'answered', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z', messages: [] }) as unknown as OrgThread
    const hold = () => CARD_STOP_LINES.forNow({ thread: t('th-aaaaaaaaaaa1', 'Bean poles'), candidates: [t('th-aaaaaaaaaaa2', 'Runner beans')], under: true })
    const off = hold()
    expect(off).not.toContain('apart="<why>"/>. Another')
    followUpJoinsFlag.set(true)
    expect(hold()).toBe(off.replace('under="th-..."/>', 'under="th-..." apart="<why>"/>'))
  })
})

describe('his follow-ups join (threads_followup_joins): the per-turn hints name separate_reason with a branch_of', () => {
  const at = '2026-12-02T09:00:00.000Z'
  const card = (id: string, title: string, more: Partial<OrgThread> = {}) => ({ id, title, state: 'answered', createdAt: at, updatedAt: at, messages: [], ...more }) as unknown as OrgThread
  const bean = card('th-bbbbbbbbbbb1', 'Bean poles')
  const his = card('th-bbbbbbbbbbb2', 'Pole height', { state: 'working', messages: [{ id: 'tm-bbbbbbbbbbb3', text: 'How tall should the bean poles be?', via: 'chat', at }] } as Partial<OrgThread>)
  /** Each of the four hints as a session reads it now (review r3, M2: they still taught a bare branch_of). */
  const hints = () => ({
    created: createdAnswer(his.id, [{ id: bean.id, title: bean.title, state: 'answered', updatedAt: at }], false)!.same_matter,
    capture: threadHintText({ threadId: his.id, title: his.title, created: true, followUp: false, duplicate: false, open: [{ id: bean.id, title: bean.title, state: 'answered' }], closed: [] }),
    stop: answeredBeforeHimReason([bean], { at, thread: card('th-bbbbbbbbbbb4', 'Bean mulch', { messages: [{ id: 'tm-bbbbbbbbbbb5', text: 'Mulch the beans too.', via: 'chat', at }] } as Partial<OrgThread>) }),
    question: ownQuestionRefusal(his, bean, 'task:garden-beans') ?? '',
  })
  /** Main's words of each (trunk, before threads_followup_joins), byte for byte. */
  const MAIN = {
    created: `If it is a separate question of one: thread_update {"id":"${his.id}","branch_of":"<that id>"}.`,
    capture: 'a separate question of one: branch_of',
    stop: 'A separate question of an open thread: branch_of on his message\'s thread. ',
    question: ` A separate question of ${bean.id} may hang under it now: branch_of "${bean.id}".`,
  }
  const ON = {
    created: `If it is a separate piece of work of one: thread_update {"id":"${his.id}","branch_of":"<that id>","separate_reason":"<why>"}.`,
    capture: 'a separate piece of work of one: branch_of with separate_reason',
    stop: 'A separate piece of work of an open thread: branch_of with separate_reason on his message\'s thread. ',
    question: ` A separate piece of work of ${bean.id} may hang under it now: branch_of "${bean.id}" with separate_reason.`,
  }
  it('off: each says main\'s words; on: each names separate_reason, every other word as off', () => {
    threadsLayersFlag.set(true); setEachQuestion(true)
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
    const hold = CARD_STOP_LINES.forNow({ thread: t('th-aaaaaaaaaaa1', 'Keel coats'), candidates: [t('th-aaaaaaaaaaa2', 'Hull paint')], under: true })
    const pair = { key: 'k', a: { thread: t('th-aaaaaaaaaaa1', 'Keel coats'), taskId: 'n' }, b: { thread: t('th-aaaaaaaaaaa2', 'Hull paint'), taskId: 'n' }, why: 'meaning', score: 0 } as RepeatCandidate
    const finding: AuditFinding = { kind: 'repeat', key: 'repeat:a+b', thread: { id: 'th-aaaaaaaaaaa1', title: 'Keel coats', state: 'answered', taskId: 'n' }, other: { id: 'th-aaaaaaaaaaa2', title: 'Hull paint', state: 'answered', taskId: 'n' }, why: 'both about the hull' }
    return {
      'rule (card lines)': ONE_MATTER_TAG_RULE_UNDER,
      'rule (ops)': ONE_MATTER_OP_RULE_UNDER,
      'Stop hold': hold,
      'turn end judge': judgeInput([pair], 'M', { branch: true }),
      'repeat notice': findingLine(finding, false),
      'docs/reference/threads.md': fs.readFileSync(path.resolve(import.meta.dirname, '../../../docs/reference/threads.md'), 'utf8'),
    }
  }

  it('each names every class with the same words, and every door but the always-loaded rule the same example', () => {
    for (const [door, text] of Object.entries(doors())) {
      // 2026-12-11: the always-loaded rule keeps the classes, its example left it (the prompt's size).
      const rule = door.startsWith('rule ')
      for (const words of [JOIN_ASKS, UNDER_ASKS, APART_ASKS]) expect(text, `${door}: ${words}`).toContain(words)
      for (const words of [JOIN_EG, UNDER_EG, APART_EG]) expect(text.includes(words), `${door}: ${words}`).toBe(!rule)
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
