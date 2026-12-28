/**
 * A thread waiting on him to pick among choices carries them as options he clicks
 * (src/core/org/thread-options.ts, src/core/ask-options.ts; 2026-11-20, the user, on a VP thread
 * whose summary listed A (recommended) and B under only Acknowledge: "if you recommend this, why
 * can I not just click it?").
 *
 * The one reader of a choice's options (the report's ask_options too), the thread's own rules
 * (1 to 5, only in needs, gone when it leaves needs). A card with none goes to him all the same (2026-12-26).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { AskOptionsError, readAskOptions, recommendedFirst } from '../../../src/core/ask-options.js'
import { threadOptionsOf } from '../../../src/core/org/thread-options.js'
import { THREADS_OPTIONS_RULE } from '../../../src/core/org/thread-rules.js'
import { THREADS_RULE_FORMS } from '../../../src/core/sessions/session-context.js'
import { opsWhereRuleIsUnread } from './thread-rule-places.js'
import { setOneCard } from '../../../src/core/org/one-card.js'
import { emptyThreads, fileMessage, normalizeThreads, openThread, patchRewordsAsk, ThreadError, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { sameOptions } from '../../../src/core/org/thread-return.js'
import { hasOtherChoices, notItsChoices } from '../../../src/core/org/held-over.js'
import { offersMore, sameDecisionExactly } from '../../../src/core/org/ask-alike.js'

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
    for (const bad of ['A', [{ label: '' }], [{ label: 'x'.repeat(81) }]]) {
      expect(() => readAskOptions(bad, 'options'), JSON.stringify(bad)).toThrow(AskOptionsError)
    }
  })

  it('one id on two choices names neither: all are numbered anew', () => {
    expect(readAskOptions([{ id: 'a', label: 'One' }, { id: 'a', label: 'Two', recommended: true }], 'options')).toEqual([{ id: 'o2', label: 'Two', recommended: true }, { id: 'o1', label: 'One' }])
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

  it('a label that says (recommended) is the pick, and its name goes without the mark: what he presses is what his sentence says', () => {
    expect(threadOptionsOf([{ label: 'Pine' }, { label: 'Chestnut (recommended)', detail: 'Forty years.' }])).toEqual([
      { id: 'o2', label: 'Chestnut', detail: 'Forty years.', recommended: true }, { id: 'o1', label: 'Pine' },
    ])
    expect(threadOptionsOf(['Chestnut (recommended)', { label: 'Pine', recommended: true }])).toEqual([{ id: 'o2', label: 'Pine', recommended: true }, { id: 'o1', label: 'Chestnut' }])
    // Two of one name are told apart by the mark alone.
    expect(threadOptionsOf(['Pine', 'Pine (recommended)']).map((o) => o.label)).toEqual(['Pine', 'Pine (recommended)'])
  })

  it('the recommended one first, each group in the writer\'s order', () => {
    expect(recommendedFirst([{ id: 'a' }, { id: 'b', recommended: true }, { id: 'c' }]).map((o) => o.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('a thread\'s options', () => {
  beforeEach(() => setOneCard(true))
  afterEach(() => setOneCard(false))

  it('a decision with no buttons reaches him, moved to needs or opened so: he answers it in words', () => {
    const { file, id } = base()
    const moved = updateThread(file, id, { state: 'needs', reply: 'Pick A or B.', ...KIND }, 'task:lead-1', at(1)).thread
    expect(moved.state).toBe('needs')
    expect(moved.options).toBeUndefined()
    const input = { title: 'Notes and artifacts', text: 'Where should notes and artifacts live?\nBoth places are backed up.', state: 'needs' as const, from: 'task' as const, ...KIND }
    expect(openThread(emptyThreads('lead-1'), input, 'task:lead-1', at(0)).thread.state).toBe('needs')
    // No message given: its one line is it, else its description; with none of them there is nothing for him (2026-12-28).
    const first = (over: object) => openThread(emptyThreads('lead-1'), { ...input, text: '', ...over }, 'task:lead-1', at(0)).thread.opener!.text
    expect([first({ tldr: 'The vault is full', description: 'Where notes live.' }), first({ tldr: ' ', description: 'Where notes live.' })]).toEqual(['The vault is full', 'Where notes live.'])
    expect(refused(() => first({})).message).toMatch(/text .* is required/)
    expect(openThread(emptyThreads('lead-1'), { ...input, options: AB }, 'task:lead-1', at(0)).thread.options).toHaveLength(2)
    expect(refused(() => openThread(emptyThreads('lead-1'), { ...input, state: 'answered', options: AB }, 'task:lead-1', at(0))).status).toBe(400)
  })

  it('options go only with needs, and leave with it: a state move, his message, a close', () => {
    const { file, id } = base()
    expect(refused(() => updateThread(file, id, { state: 'answered', options: AB }, 'task:lead-1', at(1))).status).toBe(400)
    const needs = updateThread(file, id, { state: 'needs', reply: 'Where? The vault is backed up; the repo sits beside the code.', options: AB, ...KIND }, 'task:lead-1', at(1)).file
    expect(updateThread(needs, id, { state: 'working' }, 'task:lead-1', at(2)).thread.options).toBeUndefined()
    // Taken off while it waits on him, it still waits.
    const bare = updateThread(needs, id, { options: [] }, 'task:lead-1', at(2)).thread
    expect(bare.state).toBe('needs')
    expect(bare.options).toBeUndefined()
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

// 2026-12-27: a stored label has no mark, an agent writes it again each time: compared as they came, the same choices were other ones.
describe('the pick\'s mark in a label makes no other choice, wherever a stored label meets a written one', () => {
  const stored = threadOptionsOf(['Oak (recommended)', 'Larch']), marked = ['Larch', 'Oak (recommended)']
  const item = (options: object[]) => ({ state: 'needs', title: 'Wood', ask: 'Which wood for the raised bed by the wall?', options: stored, letter: { id: 'l1', options } }) as unknown as OrgThread

  it('the same choices again are the card\'s, and a rewording only where one changed', () => {
    expect(sameOptions(marked, stored)).toBe(true)
    expect(sameOptions(['Larch', 'Oak'], [{ id: 'o1', label: 'Oak (recommended)' }, { id: 'o2', label: 'Larch' }])).toBe(true)
    expect(sameOptions(['Larch', 'Ash (recommended)'], stored)).toBe(false)
    const cur = { state: 'needs', options: stored } as unknown as OrgThread
    expect(patchRewordsAsk(cur, { options: ['Oak (recommended)', 'Larch'] })).toBe(false)
    expect(patchRewordsAsk(cur, { options: ['Oak', 'Larch (recommended)'] })).toBe(true)
  })

  it('two told apart by the mark alone stay two', () => {
    expect(sameOptions(['Oak', 'Oak (recommended)'], [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Oak (recommended)' }])).toBe(true)
    expect(sameOptions(['Oak', 'Larch'], [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Oak (recommended)' }])).toBe(false)
  })

  it('a letter\'s choices, marked in the letter, are the card\'s own', () => {
    const its = [{ id: 'a', label: 'Oak (recommended)' }, { id: 'b', label: 'Larch' }]
    expect(hasOtherChoices(item(its), 'letter')).toBe(false)
    expect(hasOtherChoices(item([its[0]!, { id: 'b', label: 'Ash' }]), 'letter')).toBe(true)
    expect(notItsChoices(['Oak', 'Larch'], item(its), 'letter')).toBe(false)
  })

  it('a decision asked on two cards is one', () => {
    const ask = 'Which wood?'
    expect(sameDecisionExactly({ ask, options: marked }, { ask, options: stored.map((o) => o.label) })).toBe(true)
    expect(offersMore({ ask, options: marked }, { ask, options: ['Oak', 'Larch'] })).toBe(false)
    expect(offersMore({ ask, options: [...marked, 'Ash'] }, { ask, options: ['Oak', 'Larch'] })).toBe(true)
  })
})

describe('every place a node reads the rule carries it', () => {
  it('the thread ops (whole); the always-loaded prompt stays within its budget without it', () => {
    for (const [name, text] of Object.entries(THREADS_RULE_FORMS)) expect(text, name).not.toContain(THREADS_OPTIONS_RULE)
    // Not in any keeper's prompt, so the two ops that write options carry it whole (thread-rule-places.ts).
    expect(opsWhereRuleIsUnread(THREADS_OPTIONS_RULE, ['thread_update', 'thread_create'])).toEqual([])
  })
})
