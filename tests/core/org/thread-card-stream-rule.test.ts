/**
 * threads_card_stream (org/card-stream-switch.ts; thread-rules.ts ONE_TAG_CARD_STREAM): the
 * always-loaded Threads block tells a session to open each thread's words with the opening line,
 * and is paid for in Walnut's own words of the same paragraph (STREAM_PAID), so it never grows. Off,
 * the block is today's byte for byte. His own words in it (the joining rule and its pruning
 * examples) are kept whole. A running session hears the change. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { THREADS_RULE_VARIANTS_REPLY, THREADS_RULE_VARIANTS_STREAM } from '../../../src/core/sessions/session-context.js'
import { ONE_MATTER_TAG_RULE, STREAM_PAID } from '../../../src/core/org/thread-rules.js'
import { CARD_OPEN_FORM } from '../../../src/lib/card-tag.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { cardStreamNow, setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { keeperPrompts } from './thread-rule-places.js'
import { dueChanges, parseInstructions, renderDue } from '../../../src/core/sessions/instruction-diff.js'

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')
const VARIANTS = [
  ['task', (v: typeof THREADS_RULE_VARIANTS_REPLY) => v.task.one.tag],
  ['taskOnly', (v: typeof THREADS_RULE_VARIANTS_REPLY) => v.taskOnly.one.tag],
  ['org.tagOn', (v: typeof THREADS_RULE_VARIANTS_REPLY) => v.org.one.tagOn],
  ['org.tagOff', (v: typeof THREADS_RULE_VARIANTS_REPLY) => v.org.one.tagOff],
] as const

afterEach(() => { setOneMatter(false); setReplyIsCard(false); setReplyTag(false); setThreadsKept(false); setCardStream(false) })

describe('the opening line in the Threads block', () => {
  it('on: each variant is no longer than the block it replaces (bytes printed)', () => {
    const rows = VARIANTS.map(([name, of]) => ({ name, before: bytes(of(THREADS_RULE_VARIANTS_REPLY)), after: bytes(of(THREADS_RULE_VARIANTS_STREAM)) }))
    console.log(`threads_card_stream block bytes: ${rows.map((r) => `${r.name} ${r.before} -> ${r.after}`).join('; ')}`)
    for (const r of rows) expect(r.after, r.name).toBeLessThanOrEqual(r.before)
  })

  it('on: it opens each thread\'s words with the opening line, and keeps every rule only this block carries', () => {
    for (const [name, of] of VARIANTS) {
      const text = of(THREADS_RULE_VARIANTS_STREAM)
      expect(text, name).toContain(`Open each thread's words with ${CARD_OPEN_FORM}, end them with its line; every line carries latest`)
      expect(text, name).not.toContain('(one thread: the reply, then its line)')
      // His own words: the joining rule and its pruning examples, whole.
      expect(text, name).toContain(ONE_MATTER_TAG_RULE)
      for (const kept of ['the reply is its thread\'s card, whole, read alone', '<walnut-card thread="th-..." state="answered" latest="..."/>', 'Open a thread yourself (thread_create)', 'never a made-up one', 'never only in a letter', 'Write each line bare, never in backticks unless it is an example for him.', 'A merge line goes alone.', 'Walnut sends back, before the turn ends, any line it cannot read or write.', 'state="done" words="<his words, exactly>"']) expect(text, name).toContain(kept)
      // Paid for in Walnut's own words, each shortened once.
      for (const [from, to] of STREAM_PAID) { expect(text, name).not.toContain(from); expect(text, name).toContain(to) }
    }
  })

  it('Threads only says the same: each thread\'s words in its two lines', () => {
    const text = THREADS_RULE_VARIANTS_STREAM.taskOnly.one.tag
    expect(text).toContain('gives each thread\'s words in its two lines')
    expect(text).not.toContain('then its line, and reads alone')
  })

  it('each paid sentence is in the block once, so its shorter form replaces exactly it', () => {
    for (const [from] of STREAM_PAID) expect(THREADS_RULE_VARIANTS_REPLY.task.one.tag.split(from), from).toHaveLength(2)
  })

  it('off: no opening line, the block of the reply as the card exactly', () => {
    for (const [name, of] of VARIANTS) expect(of(THREADS_RULE_VARIANTS_REPLY), name).not.toContain('open="')
  })

  it('in force only with the reply as the card, and every keeper\'s prompt carries it then', () => {
    setOneMatter(true); setReplyTag(true); setThreadsKept(true); setCardStream(true)
    expect(cardStreamNow()).toBe(false)
    for (const k of keeperPrompts().filter((x) => x.keeps)) expect(k.text, k.name).not.toContain(CARD_OPEN_FORM)
    setReplyIsCard(true)
    expect(cardStreamNow()).toBe(true)
    const on = keeperPrompts().filter((x) => x.keeps)
    for (const k of on) expect(k.text, k.name).toContain(CARD_OPEN_FORM)
    setCardStream(false)
    const off = keeperPrompts().filter((x) => x.keeps)
    for (const k of off) {
      expect(k.text, k.name).not.toContain(CARD_OPEN_FORM)
      expect(bytes(on.find((x) => x.name === k.name)!.text), k.name).toBeLessThanOrEqual(bytes(k.text))
    }
  })

  it('a running session hears the change as the sentences that changed, and the switch off again', () => {
    const from = `Seed order.\n\n${THREADS_RULE_VARIANTS_REPLY.task.one.tag}\n\nEnd.`
    const to = `Seed order.\n\n${THREADS_RULE_VARIANTS_STREAM.task.one.tag}\n\nEnd.`
    const due = dueChanges(parseInstructions(to), parseInstructions(from), new Set(), {})
    expect(due).not.toBeNull()
    const told = renderDue(due!)
    expect(told).toContain(CARD_OPEN_FORM)
    // Told as what changed, never the whole block again.
    expect(bytes(told)).toBeLessThan(bytes(THREADS_RULE_VARIANTS_STREAM.task.one.tag))
    const back = dueChanges(parseInstructions(from), parseInstructions(to), new Set(), {})
    expect(back).not.toBeNull()
    expect(renderDue(back!)).toContain('Each thread\'s words, then its line')
  })
})
