/**
 * The judge of an ask knows where the user is asked the same already (2026-12-26 audit: a sign-in letter was out, two
 * tasks asked for the same sign-in again on their own line, and both were judged fine). Invented data.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-asked-elsewhere'))
const store = vi.hoisted(() => ({ tasks: [] as unknown[], letters: [] as unknown[], cards: [] as unknown[] }))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...await orig<object>(), taskStoreSnapshot: async () => store.tasks, getStoreProjects: async () => [] }))
vi.mock('../../../src/core/human-inbox/store.js', async (orig) => ({ ...await orig<object>(), openLettersShared: async () => store.letters }))
vi.mock('../../../src/core/same-ask-meaning.js', async (orig) => ({ ...await orig<object>(), treeThreadAsksOf: async () => store.cards }))
vi.mock('../../../src/core/human-inbox/open-decision.js', async (orig) => ({ ...await orig<object>(), awaitsUserDecision: () => true }))

import type { Task } from '../../../src/core/types.js'
import { askedElsewhere } from '../../../src/core/same-ask-tree.js'
import type { Candidate } from '../../../src/core/org/reflection/candidates.js'
import { judgePrompt } from '../../../src/core/org/reflection/judge.js'
import { judgeInputOf } from '../../../src/core/org/reflection/pipeline.js'

const T = (id: string, over: object = {}) => ({ id, title: id, project: 'Marina', phase: 'NEED_ACTION', status: 'todo', created_at: '2026-12-20T08:00:00.000Z', ...over }) as unknown as Task
const asks = (ask: string) => ({ user_status: { state: 'needs', source: 'session', ask } })
const lead = T('lead', { org_role: 'lead' })
const a = T('dock-a', { parent_task_id: 'lead', ...asks('Sign in on the pier host') })
const b = T('dock-b', { parent_task_id: 'lead', ...asks('Please sign in to the pier host') })
const LETTER = { id: 'lt-pier-1', subject: 'Sign in on the pier host', sender: { taskId: 'lead' }, createdAt: Date.parse('2026-12-20T09:00:00Z') }
const CARD = { taskId: 'lead', title: 'lead', ask: 'Run the drill again?', where: 'thread', threadId: 'th-1', threadTitle: 'Drill', relation: 'ancestor', at: '2026-12-20T09:30:00.000Z' }

describe('where the user is asked already', () => {
  it('is the letters and the cards above, never another task\'s own line: two tasks told of each other would both take their ask back', async () => {
    Object.assign(store, { tasks: [lead, a, b], letters: [LETTER], cards: [CARD, { ...CARD, threadId: 'th-2', relation: 'team' }] })
    expect((await askedElsewhere('dock-a', true)).map((x) => x.letterId ?? x.threadId)).toEqual(['lt-pier-1', 'th-1'])
    store.letters = []; store.cards = []
    for (const id of ['dock-a', 'dock-b', 'lead']) expect(await askedElsewhere(id, true), id).toEqual([])
  })

  it('a card is told of letters alone, never of a card, and no task of its own letter', async () => {
    Object.assign(store, { tasks: [lead, a, b], letters: [LETTER, { ...LETTER, id: 'lt-own', sender: { taskId: 'dock-a' } }], cards: [CARD] })
    expect((await askedElsewhere('dock-a', false)).map((x) => x.letterId)).toEqual(['lt-pier-1'])
  })

  it('reaches the judge, one written after the ask left out', async () => {
    const c = { key: 'k', signal: 'needs_ask', task: a, sessionId: '', messages: [], from: '2026-12-20T10:00:00.000Z', to: '2026-12-20T10:00:00.000Z', ask: { text: 'Sign in on the pier host' }, evidence: [], why: '' } as unknown as Candidate
    const askedOf = vi.fn(async () => [{ at: '2026-12-20T09:00:00.000Z', place: 'letter lt-pier-1', ask: 'Sign in' }, { at: '2026-12-20T11:00:00.000Z', place: 'letter lt-late', ask: 'Later' }, { place: 'card th-1', ask: 'Drill' }])
    const input = await judgeInputOf(lead, c, { readTranscript: async () => [], rulesText: async () => '', replyLanguage: async () => null, askedElsewhere: askedOf }, [])
    expect(askedOf).toHaveBeenCalledWith('dock-a', true)
    const prompt = judgePrompt(input)
    expect(prompt).toContain('- [2026-12-20T09:00:00.000Z] letter lt-pier-1: "Sign in"')
    expect(prompt).toContain('- card th-1: "Drill"')
    expect(prompt).not.toContain('lt-late')
  })
})
