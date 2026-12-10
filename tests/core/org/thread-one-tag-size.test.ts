/**
 * Guard: the Threads rules a card-line session carries with threads_one_matter on stay short
 * (thread-rules.ts threadsOneTagRules). Every task with Threads on, and Main and every lead, carry
 * this block on every call; 2026-11-30 it was the largest Walnut block of a task's prompt (5,106
 * bytes, about 1,614 tokens) and was cut to what a session must know before it writes. What the
 * reader or the store refuses in words that name the fix moved to those refusals; this test fails
 * when the block grows past its cap, when it loses a rule only it carries, or when a refusal it
 * relies on stops teaching the fix. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_RULE_VARIANTS, THREADS_RULE_VARIANTS_ONLY, THREADS_RULE_VARIANTS_REPLY, THREADS_RULE_VARIANTS_STREAM, withSaid } from '../../../src/core/sessions/session-context.js'
import { ONE_MATTER_TAG_RULE, SAID_AT, SAID_RULE, SAID_STATES } from '../../../src/core/org/thread-rules.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { withNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { NEEDS_OPTIONS_MESSAGE } from '../../../src/core/org/thread-options.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { keeperPrompts } from './thread-rule-places.js'
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')

/**
 * Measured 2026-11-30 (task 3,063 bytes, about 996 tokens; Main and a lead 2,697 and 2,680), plus about 100 bytes.
 * 2026-12-02: +72 each, exactly what it took to put back "Walnut sends back, before the turn ends, any line it
 * cannot read or write." (still true, and a rule is never cut to fit a cap) beside the card-full words.
 */
const CAPS = { task: { tag: 3_063 + 100 + 72 }, org: { tagOn: 2_697 + 100 + 72, tagOff: 2_680 + 100 + 72 } } as const

afterEach(() => { setOneMatter(false); setReplyIsCard(false); setReplyTag(false); setThreadsKept(false); setReplySaid(false); setThreadsRequests(false) })

describe('the one-matter card-line block stays short', () => {
  it('each variant is within its cap', () => {
    const over: string[] = []
    for (const who of ['task', 'org'] as const) {
      for (const [kind, cap] of Object.entries(CAPS[who])) {
        const text = (THREADS_RULE_VARIANTS[who].one as Record<string, string>)[kind]
        if (bytes(text) > cap) over.push(`${who}.${kind}: ${bytes(text)} > ${cap}`)
      }
    }
    expect(over, 'the block grew: say it in a refusal Walnut sends when it is needed, or cut words, before raising a cap').toEqual([])
  })

  it('keeps what only it says: the judgement, the line and its states, a decision, no made-up id, the proof, one place', () => {
    for (const who of ['task', 'org'] as const) {
      for (const kind of Object.keys(CAPS[who])) {
        const text = (THREADS_RULE_VARIANTS[who].one as Record<string, string>)[kind]
        expect(text, `${who}.${kind}`).toContain(ONE_MATTER_TAG_RULE)
        expect(text).toContain('<walnut-card thread="th-..." state="answered" summary="..."/>')
        expect(text).toContain('writes his card from it')
        expect(text).toMatch(/working \(.*waiting \(.*answered \(.*done \(/)
        expect(text).toMatch(/state="needs" ask="[^"]*".*options="Larch; Oak".*kind="[^"]*" why="[^"]*"/)
        expect(text).toContain('never a made-up one')
        expect(text).toContain('proof\'s path or URL')
        expect(text).toContain('never only in a letter')
        expect(text).toContain('Your words say nothing about threads')
        // 2026-11-30 replay: a rule worded "show a line only in backticks" made sessions wrap their real lines in them.
        expect(text).toContain('Write each line bare, never in backticks unless it is an example for him.')
        expect(text).toContain('A merge line goes alone.')
        // A rule a cap once cut (2026-12-02 review): the session learns its unreadable lines come back.
        expect(text).toContain('Walnut sends back, before the turn ends, any line it cannot read or write.')
        expect(text).toContain('state="done" words="<his words, exactly>"')
        expect(text).not.toMatch(/no longer apply/)
      }
    }
    const task = THREADS_RULE_VARIANTS.task.one.tag
    expect(task).toContain('One place per update')
    expect(task).toMatch(/is on no thread goes to his inbox/)
    expect(THREADS_RULE_VARIANTS.org.one.tagOn).toContain('A thread goes with its work')
  })

  it('a decision line written as the block shows it is one Walnut reads', () => {
    const line = '<walnut-card thread="th-aaaaaaaaaaaa" state="needs" ask="Which tree for the corner?" summary="Larch grows fast; Oak lives longer. I pick Larch." options="Larch; Oak" kind="choice" why="his garden, his taste"/>'
    expect(readCardTags(`Pick one.\n${line}`)).toMatchObject({ errors: [], cards: [{ state: 'needs', options: ['Larch', 'Oak'] }] })
  })
})

/**
 * threads_reply_is_card (thread-rules.ts ONE_TAG_CARD_REPLY): the reply is the card, so the block
 * says so, and never in more bytes than the block it replaces. Measured 2026-12-02 with the switch
 * off: task 3,235, Main and a lead 2,869 and 2,852, a Threads-only task 3,572; with it on 3,233,
 * 2,867, 2,850 and 3,561 (review round 1, S5). Off, the block is today's to the byte.
 */
describe('with the reply as the card, the block says so in no more bytes', () => {
  const TODAY = { task: { tag: 3_235 }, org: { tagOn: 2_869, tagOff: 2_852 } } as const
  it('off: today\'s bytes exactly', () => {
    expect(bytes(THREADS_RULE_VARIANTS.task.one.tag)).toBe(TODAY.task.tag)
    expect(bytes(THREADS_RULE_VARIANTS.org.one.tagOn)).toBe(TODAY.org.tagOn)
    expect(bytes(THREADS_RULE_VARIANTS.org.one.tagOff)).toBe(TODAY.org.tagOff)
  })

  it('on: each variant within the bytes of the one it replaces', () => {
    for (const who of ['task', 'org'] as const) {
      for (const kind of Object.keys(TODAY[who])) {
        const off = (THREADS_RULE_VARIANTS[who].one as Record<string, string>)[kind]
        const on = (THREADS_RULE_VARIANTS_REPLY[who].one as Record<string, string>)[kind]
        expect(bytes(on), `${who}.${kind}`).toBeLessThanOrEqual(bytes(off))
      }
    }
    expect(bytes(THREADS_RULE_VARIANTS_REPLY.taskOnly.one.tag)).toBeLessThanOrEqual(bytes(THREADS_RULE_VARIANTS_ONLY.task.one.tag))
  })

  it('on: the reply is the card, each thread\'s words then its line, latest on every line, and the rules only this block carries', () => {
    for (const text of [THREADS_RULE_VARIANTS_REPLY.task.one.tag, THREADS_RULE_VARIANTS_REPLY.org.one.tagOn, THREADS_RULE_VARIANTS_REPLY.org.one.tagOff]) {
      expect(text).toContain(ONE_MATTER_TAG_RULE)
      expect(text).toContain('the reply is its thread\'s card, whole, read alone')
      // Said one way (review round 1, S5): each thread's words, then its line; every line carries latest.
      expect(text).toContain('Each thread\'s words, then its line (one thread: the reply, then its line); every line carries latest')
      expect(text).not.toContain('each under its own part')
      expect(text).toContain('<walnut-card thread="th-..." state="answered" latest="..."/>')
      expect(text).toContain('at most 60 width units')
      expect(text).not.toContain('summary=')
      expect(text).not.toContain('for a fuller summary')
      expect(text).toContain('writes his card from it')
      expect(text).toMatch(/working \(.*waiting \(.*answered \(.*done \(/)
      expect(text).toMatch(/state="needs" ask="[^"]*".*options="Larch; Oak".*kind="[^"]*" why="[^"]*"/)
      for (const kept of ['never a made-up one', 'proof\'s path or URL', 'never only in a letter', 'Your words say nothing about threads', 'Write each line bare, never in backticks unless it is an example for him.', 'A merge line goes alone.', 'Walnut sends back, before the turn ends, any line it cannot read or write.', 'state="done" words="<his words, exactly>"']) expect(text).toContain(kept)
    }
    expect(THREADS_RULE_VARIANTS_REPLY.taskOnly.one.tag).toContain('then your reply whole')
    expect(THREADS_RULE_VARIANTS_REPLY.taskOnly.one.tag).toContain('gives each thread\'s words, then its line, and reads alone')
  })

  it('every keeper\'s prompt carries it with the switch on, and today\'s block with it off', () => {
    setOneMatter(true); setReplyTag(true); setThreadsKept(true)
    const off = keeperPrompts().filter((k) => k.keeps)
    for (const k of off) { expect(k.text, k.name).toContain('summary="..."/>'); expect(k.text, k.name).not.toContain('latest="..."/>') }
    setReplyIsCard(true)
    for (const k of keeperPrompts().filter((x) => x.keeps)) {
      expect(k.text, k.name).toContain('<walnut-card thread="th-..." state="answered" latest="..."/>')
      expect(bytes(k.text), k.name).toBeLessThanOrEqual(bytes(off.find((x) => x.name === k.name)!.text))
    }
  })
})

/**
 * threads_reply_said (stage 3d; thread-rules.ts SAID_STATES and SAID_RULE through session-context.ts
 * withSaid): update one of the states and one sentence after them, only while the contract is in force
 * (the reply as the card, numbered requests on). Measured 2026-12-10 on top of the lead's close rule
 * (thread-node-close.ts NODE_CLOSE_SWAPS, which costs these blocks no byte): 204 bytes (46 for update
 * among the states, 158 for the sentence; the earlier form, update in the sentence only, was 221 and
 * no session wrote update: thread-rules.ts SAID_RULE, the trial), so a task's block is 3,437 bytes on
 * (3,233 off), Main's and a lead's 3,071 and 3,054 (2,867 and 2,850), a Threads-only task's 3,765
 * (3,561). The cap is the earlier form's 221.
 */
describe('with the agent\'s word on its reply, the block grows by its states and its one sentence only', () => {
  const SAID_MAX = 221
  const said = () => bytes(SAID_RULE) + bytes(SAID_STATES.to) - bytes(SAID_STATES.from)
  const TODAY = { task: { tag: 3_233 }, org: { tagOn: 2_867, tagOff: 2_850 } } as const
  const variants = (): Array<[string, string]> => [
    ...(['task', 'org'] as const).flatMap((who) => Object.keys(TODAY[who]).flatMap((kind) => [
      [`${who}.${kind}`, (THREADS_RULE_VARIANTS_REPLY[who].one as Record<string, string>)[kind]],
      [`stream ${who}.${kind}`, (THREADS_RULE_VARIANTS_STREAM[who].one as Record<string, string>)[kind]],
    ] as Array<[string, string]>)),
    ['taskOnly.tag', THREADS_RULE_VARIANTS_REPLY.taskOnly.one.tag],
  ]
  const inForce = () => { setOneMatter(true); setReplyTag(true); setReplyIsCard(true); setThreadsRequests(true); setReplySaid(true) }

  it('off, or not in force: today\'s bytes exactly', () => {
    for (const [name, text] of variants()) expect(withSaid(text), name).toBe(text)
    // Its own switch on, the reply not the card: not in force.
    setThreadsRequests(true); setReplySaid(true)
    for (const [name, text] of variants()) expect(withSaid(text), name).toBe(text)
    // In force for the reader, numbered requests off: nothing to number, nothing taught.
    inForce(); setThreadsRequests(false)
    for (const [name, text] of variants()) expect(withSaid(text), name).toBe(text)
    expect(bytes(THREADS_RULE_VARIANTS_REPLY.task.one.tag)).toBe(TODAY.task.tag)
  })

  it('on: update among the states and the sentence once right after them, and no other byte, on top of the lead\'s close rule', () => {
    expect(said()).toBeLessThanOrEqual(SAID_MAX)
    inForce()
    for (const [name, text] of variants()) {
      for (const closes of [false, true]) {
        const base = withNodeCloses(text, closes)
        const on = withSaid(base)
        expect(base.split(SAID_STATES.from).length, name).toBe(2)
        expect(bytes(on) - bytes(base), name).toBe(said())
        expect(on.split(SAID_RULE).length, name).toBe(2)
        expect(on.split(SAID_STATES.to).length, name).toBe(2)
        expect(on, name).toMatch(/update \(news for him, work goes on\), waiting \([^)]*\), answered \([^)]*\) or done \([^)]*\)\. A reply or late result for an earlier request/)
        expect(on.replace(SAID_RULE, '').replace(SAID_STATES.to, SAID_STATES.from), name).toBe(base)
      }
    }
    for (const who of ['task', 'org'] as const) {
      for (const [kind, today] of Object.entries(TODAY[who])) {
        const text = withSaid(withNodeCloses((THREADS_RULE_VARIANTS_REPLY[who].one as Record<string, string>)[kind], true))
        expect(bytes(text), `${who}.${kind}`).toBeLessThanOrEqual(today + SAID_MAX)
      }
    }
  })

  it('says each new word the way the reader takes it: update, continues and replaces by number, from the note', () => {
    // update is a value of state, listed with the others (the trial: in a sentence of its own after them, no session wrote it).
    expect(SAID_STATES.to.startsWith('state: working (')).toBe(true)
    expect(SAID_STATES.to).toMatch(/^state: working \([^)]*\), update \([^)]*\), waiting$/)
    // Never a bare `update:`, which the rules' `latest:` and `summary:` would make read as an attribute.
    for (const s of [SAID_RULE, SAID_STATES.to]) expect(s).not.toMatch(/(^|[^"])update:/)
    expect(SAID_RULE).toContain('continues="#57"')
    expect(SAID_RULE).toContain('replaces="#57"')
    expect(SAID_RULE).toContain('notes on his messages')
    expect(SAID_AT.endsWith(' ')).toBe(true)
    const line = '<walnut-card thread="th-aaaaaaaaaaaa" state="update" latest="Bed 3 planted" continues="#57"/>'
    expect(readCardTags(`Bed 3 planted.\n${line}`, { reply: true, said: true })).toMatchObject({ errors: [], cards: [{ state: 'working', update: true, continues: [57] }] })
    expect(readCardTags(`Plant 15 cm, not 10.\n<walnut-card thread="th-aaaaaaaaaaaa" state="answered" latest="15 cm" replaces="#57"/>`, { reply: true, said: true }).errors).toEqual([])
  })

  it('every keeper\'s prompt carries it once with the contract in force, and none with it off', () => {
    setOneMatter(true); setReplyTag(true); setThreadsKept(true); setReplyIsCard(true); setThreadsRequests(true)
    const off = keeperPrompts().filter((k) => k.keeps)
    for (const k of off) { expect(k.text, k.name).not.toContain(SAID_RULE); expect(k.text, k.name).not.toContain(SAID_STATES.to) }
    setReplySaid(true)
    for (const k of keeperPrompts().filter((x) => x.keeps)) {
      expect(k.text.split(SAID_RULE).length, k.name).toBe(2)
      expect(k.text.split(SAID_STATES.to).length, k.name).toBe(2)
      expect(bytes(k.text) - bytes(off.find((x) => x.name === k.name)!.text), k.name).toBe(said())
    }
  })
})

describe('what left the block is taught by the refusal that fires', () => {
  const read = (lines: string[]) => readCardTags(['Done.', ...lines].join('\n')).errors.join(' | ')
  it('one line per thread, at most six, at the reply\'s end, a quote as &quot;', () => {
    const a = '<walnut-card thread="th-aaaaaaaaaaaa" state="answered"/>'
    expect(read([a, a])).toMatch(/one line per thread/)
    expect(read(Array.from({ length: 7 }, (_, i) => `<walnut-card thread="th-aaaaaaaaaa0${i}" state="answered"/>`))).toMatch(/at most 6 card lines/)
    expect(readCardTags(`${a}\nOne.\nTwo.\nThree.\nFour.`).errors.join(' ')).toMatch(/not among the reply's last lines: move it to the end/)
    expect(read(['<walnut-card thread="th-aaaaaaaaaaaa" state="answered" summary="he said "yes" today"/>'])).toMatch(/a quote inside a value is &quot;/)
    // What goes back carries the line's form with the reason.
    expect(CARD_STOP_LINES.unread('x')).toContain('<walnut-card thread="th-..." state="answered"/>')
  })

  it('a decision\'s kind, why and options, and a merge\'s words, are named as the line\'s attributes', () => {
    const kind = userKindVerdict({ user_kind: 'choice' })
    expect(kind.ok).toBe(false)
    expect(CARD_STOP_LINES.needs('th-aaaaaaaaaaaa', kind.ok ? '' : kind.message)).toContain('kind="..." and user_kind_why is why="..."')
    expect(CARD_STOP_LINES.needs('th-aaaaaaaaaaaa', NEEDS_OPTIONS_MESSAGE)).toContain('options="first; second", 1 to 5, the one you recommend first')
    expect(CARD_STOP_LINES.merge('th-aaaaaaaaaaaa', 'merging into it takes user_words')).toContain('words="..."')
  })

  it('a line with no id Walnut gave is dropped, saying where ids come from', () => {
    expect(CARD_STOP_LINES.unnamed('none')).toMatch(/whose id you were given, in the note on his message/)
  })
})

describe('a running session hears the change', () => {
  it('a task coming from the each-question block is told no more than the block and its frame', () => {
    // A versioned block reworded past a sentence list is told as its new line under one frame.
    const from = `Seed order.\n\n${THREADS_RULE_VARIANTS.task.each.tag}\n\nEnd.`
    const to = `Seed order.\n\n${THREADS_RULE_VARIANTS.task.one.tag}\n\nEnd.`
    const due = dueChanges(parseInstructions(to), parseInstructions(from), new Set(), {})
    expect(due).not.toBeNull()
    const told = renderDue(due!)
    expect(told).toContain(ONE_MATTER_TAG_RULE)
    expect(bytes(told)).toBeLessThanOrEqual(bytes(THREADS_RULE_VARIANTS.task.one.tag) + 300)
  })
})
