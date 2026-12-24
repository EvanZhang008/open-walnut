/**
 * A thread waiting on him to pick among choices carries them as options he clicks
 * (src/core/org/thread-options.ts, src/core/ask-options.ts; 2026-11-20, the user, on a VP thread
 * whose summary listed A (recommended) and B under only Acknowledge: "if you recommend this, why
 * can I not just click it?").
 *
 * The one reader of a choice's options (the report's ask_options too), the thread's own rules
 * (1 to 5, only in needs, gone when it leaves needs), and the guard: an agent's needs write whose
 * words list lettered or numbered choices with no options is refused 409 needs_options.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { AskOptionsError, readAskOptions, recommendedFirst } from '../../../src/core/ask-options.js'
import { lacksOptions, NEEDS_OPTIONS_MESSAGE, threadOptionsOf } from '../../../src/core/org/thread-options.js'
import { THREADS_OPTIONS_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_LINE, TASK_THREADS_LINE } from '../../../src/core/sessions/session-context.js'
import { getOp } from '../../../src/ops/index.js'
import { opsWhereRuleIsUnread } from './thread-rule-places.js'
import { setOneCard } from '../../../src/core/org/one-card.js'
import { emptyThreads, fileMessage, normalizeThreads, openThread, ThreadError, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 6, min)).toISOString()
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his own notes and how he keeps them' }
const AB = [{ label: 'Keep notes in the vault', detail: 'One place, searchable', recommended: true }, { label: 'Keep notes beside the code' }]

function base(): { file: ThreadsFile; id: string } {
  const f = fileMessage(emptyThreads('lead-1'), { text: 'Where should the notes and artifacts live?', via: 'chat', at: at(0) })
  return { file: f.file, id: f.thread.id }
}
const refused = (fn: () => unknown): ThreadError => {
  try { fn() } catch (err) { if (err instanceof ThreadError) return err; throw err }
  throw new Error('not refused')
}

describe('the one reader of a choice\'s options', () => {
  it('reads labels and objects, with ids, a line of detail, and the recommended one first', () => {
    expect(readAskOptions(['Yes, ship it', { id: 'later', label: '  Not  yet ', detail: 'After the review', recommended: true }], 'options')).toEqual([
      { id: 'later', label: 'Not yet', detail: 'After the review', recommended: true },
      { id: 'o1', label: 'Yes, ship it' },
    ])
    expect(readAskOptions(undefined, 'options')).toEqual([])
  })

  it('refuses what it cannot show as a button', () => {
    for (const bad of ['A', [{ label: '' }], [{ label: 'x'.repeat(81) }], [{ id: 'a', label: 'One' }, { id: 'a', label: 'Two' }]]) {
      expect(() => readAskOptions(bad, 'options'), JSON.stringify(bad)).toThrow(AskOptionsError)
    }
  })

  it('a line of detail is cut to 200, and one that is no string is dropped (a report took none before)', () => {
    expect(readAskOptions([{ label: 'One', detail: 'y'.repeat(201) }], 'options')[0].detail).toHaveLength(200)
    expect(readAskOptions([{ label: 'One', detail: 3 }], 'options')).toEqual([{ id: 'o1', label: 'One' }])
  })

  it('a thread takes 1 to 5, or none', () => {
    expect(threadOptionsOf([])).toEqual([])
    expect(threadOptionsOf(['I am ready'])).toEqual([{ id: 'o1', label: 'I am ready' }])
    expect(() => threadOptionsOf(['1', '2', '3', '4', '5', '6'])).toThrow(/1 to 5/)
    expect(threadOptionsOf(AB)).toHaveLength(2)
  })

  it('the recommended one first, each group in the writer\'s order', () => {
    expect(recommendedFirst([{ id: 'a' }, { id: 'b', recommended: true }, { id: 'c' }]).map((o) => o.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('a thread\'s options', () => {
  beforeEach(() => setOneCard(true))
  afterEach(() => setOneCard(false))

  // 2026-12-21 (the user, of a card that asked him to choose and had nothing to press): the buttons are a
  // field, so whether they are there is read from the field and never guessed from the words.
  it('a needs write with no options is refused 409, whatever its words and the one-card setting; with options it goes', () => {
    const { file, id } = base()
    for (const oneCard of [true, false]) {
      setOneCard(oneCard)
      for (const reply of ['Pick A or B.\nA (recommended): the vault.\nB: beside the code.', 'Both places are backed up every night.']) {
        const e = refused(() => updateThread(file, id, { state: 'needs', reply, ...KIND }, 'task:lead-1', at(1)))
        expect(e).toMatchObject({ code: 'needs_options', status: 409, message: NEEDS_OPTIONS_MESSAGE })
        const ok = updateThread(file, id, { state: 'needs', reply, options: AB, ...KIND }, 'task:lead-1', at(1)).thread
        expect(ok.options?.map((o) => o.label)).toEqual(['Keep notes in the vault', 'Keep notes beside the code'])
      }
    }
    // His own writes are never asked.
    expect(updateThread(file, id, { state: 'needs', reply: 'Later.' }, 'human', at(1)).thread.state).toBe('needs')
  })

  it('only a fact he types (user_info) goes with none', () => {
    expect(lacksOptions(undefined, 'user_info')).toBe(false)
    for (const kind of ['user_own', 'outward', undefined]) {
      expect(lacksOptions(undefined, kind), String(kind)).toBe(true)
      expect(lacksOptions([], kind), String(kind)).toBe(true)
      expect(lacksOptions(AB, kind), String(kind)).toBe(false)
    }
    const { file, id } = base()
    const typed = { state: 'needs' as const, reply: 'The gate code is on the note at the shed.', user_kind: 'user_info', user_kind_why: 'only he knows the gate code' }
    expect(updateThread(file, id, typed, 'task:lead-1', at(1)).thread.state).toBe('needs')
  })

  it('a thread the node opens in needs is held to the same rule', () => {
    const input = { title: 'Notes and artifacts', text: 'Where should notes and artifacts live?', reply: 'Both places are backed up every night.', state: 'needs' as const, from: 'task' as const, ...KIND }
    expect(refused(() => openThread(emptyThreads('lead-1'), input, 'task:lead-1', at(0))).code).toBe('needs_options')
    const t = openThread(emptyThreads('lead-1'), { ...input, options: AB }, 'task:lead-1', at(0)).thread
    expect(t.options).toHaveLength(2)
    expect(refused(() => openThread(emptyThreads('lead-1'), { ...input, state: 'answered', options: AB }, 'task:lead-1', at(0))).status).toBe(400)
  })

  it('options go only with needs, and leave with it: a state move, his message, a close', () => {
    const { file, id } = base()
    expect(refused(() => updateThread(file, id, { state: 'answered', options: AB }, 'task:lead-1', at(1))).status).toBe(400)
    const needs = updateThread(file, id, { state: 'needs', reply: 'Where? The vault is backed up; the repo sits beside the code.', options: AB, ...KIND }, 'task:lead-1', at(1)).file
    expect(updateThread(needs, id, { state: 'working' }, 'task:lead-1', at(2)).thread.options).toBeUndefined()
    // While it waits on him its buttons cannot be taken off.
    expect(refused(() => updateThread(needs, id, { options: [] }, 'task:lead-1', at(2))).code).toBe('needs_options')
    // His answer (the clicked label, filed as his words) ends its needs and its options.
    const answered = fileMessage(needs, { text: 'Keep notes in the vault', via: 'follow-up', threadId: id, at: at(3) })
    expect(answered.thread).toMatchObject({ state: 'working' })
    expect(answered.thread.options).toBeUndefined()
    expect(updateThread(needs, id, { close: 'acked' }, 'human', at(3)).thread.options).toBeUndefined()
  })

  it('stored options read back leniently: a broken list, or one on a thread not in needs, is dropped', () => {
    const { file, id } = base()
    const needs = updateThread(file, id, { state: 'needs', reply: 'Where? The vault is backed up; the repo sits beside the code.', options: AB, ...KIND }, 'task:lead-1', at(1)).file
    const raw = JSON.parse(JSON.stringify(needs)) as ThreadsFile
    expect(normalizeThreads(raw, 'lead-1').threads[0].options).toHaveLength(2)
    raw.threads[0].options = [{ id: 'x', label: '' }] as never
    expect(normalizeThreads(raw, 'lead-1').threads[0].options).toBeUndefined()
    const off = JSON.parse(JSON.stringify(needs)) as ThreadsFile
    off.threads[0].state = 'answered'
    expect(normalizeThreads(off, 'lead-1').threads[0].options).toBeUndefined()
  })
})

describe('every place a node reads the rule carries it', () => {
  it('the thread ops (whole) and their options field; the always-loaded prompt stays within its budget without it', () => {
    expect(THREADS_LINE).not.toContain(THREADS_OPTIONS_RULE)
    expect(TASK_THREADS_LINE).not.toContain(THREADS_OPTIONS_RULE)
    // Not in any keeper's prompt, so the two ops that write options carry it whole (thread-rule-places.ts).
    expect(opsWhereRuleIsUnread(THREADS_OPTIONS_RULE, ['thread_update', 'thread_create'])).toEqual([])
    for (const name of ['thread_update', 'thread_create']) {
      expect(getOp(name)!.input.options?.description, name).toContain('needs_options')
    }
  })
})
