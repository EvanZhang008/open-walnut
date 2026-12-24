/**
 * A decision id Walnut gave a card because its words look like another question's is no certain
 * match for a merge (src/core/org/ask-id-words.ts, thread-merge-way.ts waitingOn). 2026-12-15: with
 * threads_reply_tag on, the card line "Which day should the hedge be trimmed?" (Monday or Tuesday)
 * got the decision id of the task's question "Which day should the apple trees be pruned?" (Monday
 * or Tuesday); a merge of the hedge card into the apple card, or into the task's own question card,
 * then went through with no statement and the hedge decision was gone.
 *
 * Each pair here is refused both ways, with the refusal that names the stated call
 * (`decision: "same"`), and that stated call goes; an id given for certain still merges as before.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { carriedDecision } from '../../../src/core/org/thread-merge-way.js'

const NODE = 'orchard-helper'
const BY = `task:${NODE}` as const
const NOW = Date.parse('2026-12-15T09:00:00.000Z')
const at = (hAgo: number) => new Date(NOW - hAgo * 3_600_000).toISOString()
const APPLE = 'Which day should the apple trees be pruned?'
const HEDGE = 'Which day should the hedge be trimmed?'
const DAYS = [{ id: 'o1', label: 'Monday', recommended: true }, { id: 'o2', label: 'Tuesday' }] as OrgThread['options']
const ID = 'ask-apple1'

const card = (id: string, hAgo: number, extra: Partial<OrgThread>): OrgThread => ({
  id, title: `Garden card ${id}`, titled: true, state: 'answered', messages: [], createdAt: at(hAgo), updatedAt: at(hAgo - 1), by: BY, ...extra,
} as OrgThread)
/** The task's own question, on the thread Walnut opened for it. */
const appleQuestion = (h = 10) => card('th-a1a1a1a1', h, { state: 'pending', title: APPLE, askThread: { id: ID, at: at(h) }, reportAsk: { id: ID, at: at(h), ask: APPLE } })
/** A card in needs asking the apple question under the task's id, given for certain. */
const appleNeeds = (h = 10) => card('th-a2a2a2a2', h, { state: 'needs', title: 'Pruning the apple trees', ask: APPLE, options: DAYS, askId: ID })
/** The hedge card, given the apple question's id by its words (the mark), or with no mark (`marked` false). */
const hedge = (marked = true, h = 5) => card('th-b1b1b1b1', h, { state: 'needs', title: 'Trimming the hedge', ask: HEDGE, options: DAYS, askId: ID, ...(marked ? { askIdByWords: ID } : {}) })

const fileOf = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads } as ThreadsFile)
type Tried = { ok: true; kept: OrgThread; file: ThreadsFile } | { ok: false; why: string | undefined; message: string }
function tryMerge(file: ThreadsFile, from: string, into: string, stated = false): Tried {
  try {
    const r = mergeThreads(file, from, into, BY, at(0), stated ? { sameDecision: true } : {})
    return { ok: true, kept: r.thread, file: r.file }
  } catch (err) {
    if (!(err instanceof ThreadError)) throw err
    return { ok: false, why: err.mergeRefusal, message: err.message }
  }
}
/** The stated merge a refusal names: its `from` and `into`. */
function statedCall(message: string): { from: string; into: string } | null {
  const m = /thread_update \{"id":"([^"]+)","merge_into":"([^"]+)","decision":"same","left_open":"\.\.\."\}/.exec(message)
  return m ? { from: m[1]!, into: m[2]! } : null
}

describe('an id given by likeness of words is no certain match', () => {
  for (const [name, other] of [['the task\'s own question card', appleQuestion], ['a needs card asking the apple question', appleNeeds]] as const) {
    it(`the hedge card and ${name}: refused both ways, naming the stated call, which goes`, () => {
      const file = fileOf(other(), hedge())
      for (const [f, i] of [['th-b1b1b1b1', other().id], [other().id, 'th-b1b1b1b1']] as const) {
        const r = tryMerge(file, f, i)
        expect(r.ok, r.ok ? `${f} into ${i} went with no statement: ${JSON.stringify({ state: r.kept.state, ask: r.kept.ask, askId: r.kept.askId })}` : '').toBe(false)
        if (r.ok) continue
        expect(r.why).toBe('two_decisions')
        const call = statedCall(r.message)
        expect(call, `the refusal names the stated call: ${r.message}`).not.toBeNull()
        const said = tryMerge(file, call!.from, call!.into, true)
        expect(said.ok, said.ok ? '' : said.message).toBe(true)
      }
    })
  }

  it('a card that moves carries its id with how it was given onto the card that stays', () => {
    const into = card('th-a3a3a3a3', 10, { state: 'working', title: 'Orchard jobs', askIdByWords: 'ask-0ther1' })
    expect(carriedDecision(into, hedge(), { certain: false, stated: false })).toMatchObject({ state: 'needs', ask: HEDGE, askId: ID, askIdByWords: ID })
    const certain = carriedDecision(into, hedge(false), { certain: false, stated: false })
    expect(certain.askId).toBe(ID)
    expect(certain.askIdByWords).toBeUndefined()
  })

  it('a mark of an id the card no longer holds says nothing: the pair is one decision by the id, as before', () => {
    const stale = { ...hedge(), askIdByWords: 'ask-0ther1' }
    expect(tryMerge(fileOf(appleQuestion(), stale), stale.id, 'th-a1a1a1a1').ok).toBe(true)
  })

  it('with no mark (an id given for certain) the pair is one decision by its id and merges, as before', () => {
    for (const other of [appleQuestion, appleNeeds]) {
      const r = tryMerge(fileOf(other(), hedge(false)), 'th-b1b1b1b1', other().id)
      expect(r.ok, r.ok ? '' : r.message).toBe(true)
    }
  })
})
