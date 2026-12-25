/**
 * Who may read a private task's card (src/core/org/card-read-brake.ts): every relation a reader can
 * have to the card, every kind of hold, both open switches both ways, and the relation the brake
 * must keep with what Walnut's own notes hand out (privacyAllows): a card a note names to a task is
 * always one that task may read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
const state = vi.hoisted(() => ({
  /** Session id -> its task ('' = a session with no task). */
  sessions: {} as Record<string, string>,
  tasks: {} as Record<string, { id: string }>,
  routines: {} as Record<string, Record<string, unknown>>,
}))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({
  resolveCaller: async (sid: string | undefined) => (!sid ? { kind: 'human' }
    : sid in state.sessions ? { kind: 'session', record: { claudeSessionId: sid, ...(state.sessions[sid] ? { taskId: state.sessions[sid] } : {}) } }
      : { kind: 'external' }),
}))
vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = state.tasks[id]; if (!t) throw new Error(`No task ${id}`); return t },
}))
vi.mock('../../../src/core/routines/routines-core.js', () => ({
  getRoutine: async (id: string) => { const job = state.routines[id]; if (!job) throw new Error(`No routine ${id}`); return { job } },
}))

import { cardReaderOf, cardRefusal, cardRelation, CARD_READ_ALLOWS, privateCardError, privateOf, type CardReadContext } from '../../../src/core/org/card-read-brake.js'
import { privacyAllows } from '../../../src/core/ask-repeat.js'
import { orgPlaces } from '../../../src/core/org/thread-follow.js'
import { CALLER_TRIGGER_HEADER, holdRelayTrigger, _resetTriggerCallersForTesting } from '../../../src/core/hosts/trigger-caller.js'
import { setLocalProofModeForTest } from '../../../src/web/routes/local-person-proof.js'
import { SYNC_HOLD_STATES, type SyncHoldState, type Task } from '../../../src/core/types.js'

const AT = '2026-06-10T12:00:00.000Z'
const PROJECTS = { Garden: { source: 'local' as never }, Allotment: { source: 'tracker' as never } }
const task = (id: string, over: Partial<Task> = {}): Task =>
  ({ id, title: `Title of ${id}`, project: 'Garden', source: 'local', phase: 'IN_PROGRESS', status: 'in_progress', ...over }) as Task
const held = (s: SyncHoldState = 'private'): Partial<Task> => ({ sync_hold: { target: 'tracker' as never, state: s, at: AT } })

const MAIN = task('main', { org_role: 'main', project: 'Inbox' })
const VP = task('vp', { org_role: 'lead', project: 'Garden', org_leads: ['Allotment'] })
const LEAD = task('lead', { org_role: 'lead', project: 'Allotment', source: 'tracker' as never, parent_task_id: 'vp' })
const HOLDER = task('holder', { project: 'Allotment', source: 'local', parent_task_id: 'lead', ...held() })
const LISTED = task('listed')
const BELOW = task('below', { parent_task_id: 'holder', project: 'Allotment', source: 'tracker' as never })
const DEEP = task('deep', { parent_task_id: 'below', project: 'Allotment', source: 'tracker' as never })
const STRANGER = task('stranger')
const ASK = task('ask', { project: 'Ask Gardener', walnut_agent: true } as Partial<Task>)
const ALL = [MAIN, VP, LEAD, HOLDER, LISTED, BELOW, DEEP, STRANGER, ASK]

const ctxOf = (all: Task[], over: Partial<CardReadContext> = {}): CardReadContext =>
  ({ byId: new Map(all.map((t) => [t.id, t])), projects: PROJECTS, places: orgPlaces(all), ...over })
const CTX = ctxOf(ALL)
const CARD = { holder: 'holder', tasks: ['listed'] }

describe('who may read a private card', () => {
  it.each([
    ['the holder', HOLDER, 'holder'],
    ['its lead', LEAD, 'above'],
    ['the VP above the lead', VP, 'above'],
    ['Main', MAIN, 'main'],
    ['a task the card lists', LISTED, 'listed'],
    ['a Personal AI conversation', ASK, 'ask'],
  ])('%s may', (_name, reader, relation) => {
    expect(cardRelation(reader, CARD, CTX)).toBe(relation)
    expect(cardRefusal(reader, CARD, CTX)).toBeNull()
  })

  it.each([
    ['a task under the holder that is not listed', BELOW, 'below'],
    ['one two levels under it', DEEP, 'below'],
    ['any other task', STRANGER, 'stranger'],
    ['a caller with no task', null, 'no_task'],
  ])('%s may not, and is told the holder and why', (_name, reader, relation) => {
    expect(cardRefusal(reader, CARD, CTX)).toEqual({ holder: 'holder', why: 'hold', state: 'private', relation })
  })

  it('a plain parent above the holder may, with no Org role', () => {
    const parent = task('parent')
    const child = task('child', { parent_task_id: 'parent', ...held() })
    expect(cardRefusal(parent, { holder: 'child' }, ctxOf([parent, child]))).toBeNull()
  })

  it('a private task that is a stranger to the card is refused like any other', () => {
    const other = task('other', held())
    expect(cardRefusal(other, CARD, ctxOf([...ALL, other]))?.relation).toBe('stranger')
  })

  it('a parent chain that loops ends', () => {
    const a = task('a', { parent_task_id: 'b' }), b = task('b', { parent_task_id: 'a' })
    expect(cardRefusal(a, CARD, ctxOf([...ALL, a, b]))?.relation).toBe('stranger')
  })
})

describe('the two open questions are one switch each', () => {
  it('the defaults: a Personal AI conversation may, a task under the holder may not', () => {
    expect(CARD_READ_ALLOWS).toEqual({ ask: true, below: false })
  })

  it('ask off refuses only the Personal AI conversation', () => {
    const ctx = ctxOf(ALL, { allows: { ask: false } })
    expect(cardRefusal(ASK, CARD, ctx)?.relation).toBe('ask')
    expect(cardRefusal(MAIN, CARD, ctx)).toBeNull()
    expect(cardRefusal(LISTED, CARD, ctx)).toBeNull()
  })

  it('below on lets every task under the holder read, and no stranger', () => {
    const ctx = ctxOf(ALL, { allows: { below: true } })
    expect(cardRefusal(BELOW, CARD, ctx)).toBeNull()
    expect(cardRefusal(DEEP, CARD, ctx)).toBeNull()
    expect(cardRefusal(STRANGER, CARD, ctx)?.relation).toBe('stranger')
  })

  it('a conversation under the holder reads when either switch lets it', () => {
    const both = task('both', { project: 'Ask Gardener', walnut_agent: true, parent_task_id: 'holder' } as Partial<Task>)
    const all = [...ALL, both]
    const may = (ask: boolean, below: boolean) => cardRefusal(both, CARD, ctxOf(all, { allows: { ask, below } })) === null
    expect([may(true, false), may(false, true), may(true, true), may(false, false)]).toEqual([true, true, true, false])
  })
})

describe('what makes a card private', () => {
  it.each([...SYNC_HOLD_STATES])('a holder held as %s', (s) => {
    const h = task('h', held(s))
    expect(cardRefusal(STRANGER, { holder: 'h' }, ctxOf([h, STRANGER]))).toEqual({ holder: 'h', why: 'hold', state: s, relation: 'stranger' })
  })

  it('a local task in a project that syncs, with no hold', () => {
    const h = task('h', { project: 'Allotment' })
    expect(cardRefusal(STRANGER, { holder: 'h' }, ctxOf([h, STRANGER]))).toEqual({ holder: 'h', why: 'local_in_synced', relation: 'stranger' })
  })

  it('a listed private task, on the card of an ordinary holder; the holder still reads it', () => {
    const p = task('p', held('chosen'))
    const ctx = ctxOf([...ALL, p])
    const card = { holder: 'listed', tasks: ['p'] }
    expect(cardRefusal(STRANGER, card, ctx)).toMatchObject({ holder: 'listed', why: 'hold', state: 'chosen' })
    expect(cardRefusal(LISTED, card, ctx)).toBeNull()
  })

  it('an ordinary card is open to every session, one with no task too', () => {
    for (const reader of [STRANGER, HOLDER, null]) expect(cardRefusal(reader, { holder: 'listed', tasks: ['vp'] }, CTX)).toBeNull()
  })

  it('a deleted task on a card, listed or its holder, does not make it private by itself', () => {
    expect(cardRefusal(STRANGER, { holder: 'listed', tasks: ['gone'] }, CTX)).toBeNull()
    expect(cardRefusal(STRANGER, { holder: 'gone' }, CTX)).toBeNull()
    // Beside a private one, the private one still counts.
    expect(cardRefusal(STRANGER, { holder: 'listed', tasks: ['gone', 'holder'] }, CTX)?.state).toBe('private')
  })

  it('privateOf names each marked id once, in the card\'s order', () => {
    expect(privateOf(['listed', 'holder', 'gone', 'holder'], CTX.byId, PROJECTS)).toEqual(['holder'])
  })
})

describe('with the org off (no places)', () => {
  const ctx = ctxOf(ALL, { places: null })
  it('Main still reads, and so does the parent chain; a stranger does not', () => {
    expect(cardRefusal(MAIN, CARD, ctx)).toBeNull()
    expect(cardRefusal(LEAD, CARD, ctx)).toBeNull()
    expect(cardRefusal(VP, CARD, ctx)).toBeNull()
    expect(cardRefusal(STRANGER, CARD, ctx)?.relation).toBe('stranger')
  })
})

describe('what a note hands out, the brake lets through', () => {
  it('privacyAllows on a card implies the brake allows it, for every generated card and reader', () => {
    // Every shape a task can have for either rule, and every one of them as reader, holder and listed.
    const shapes: Array<[string, Partial<Task>]> = [
      ['local', {}],
      ['inbox', { project: 'Inbox' }],
      ['noproject', { project: undefined }],
      ['synced', { project: 'Allotment', source: 'tracker' as never }],
      ['localInSynced', { project: 'Allotment' }],
      ['unknownProject', { project: 'Orchard' }],
      ...SYNC_HOLD_STATES.map((s): [string, Partial<Task>] => [s, held(s)]),
      ['area', { router_area_id: 'home' } as Partial<Task>],
      ['areaHeld', { router_area_id: 'home', ...held() } as Partial<Task>],
      ['lead', { org_role: 'lead' }],
      ['main', { org_role: 'main' }],
      ['ask', { project: 'Ask Gardener' }],
    ]
    const all = shapes.map(([id, over]) => task(id, over))
    const ids = [...all.map((t) => t.id), 'gone']
    let told = 0
    const broken: string[] = []
    for (const places of [orgPlaces(all), null]) for (const ask of [true, false]) {
      const ctx = ctxOf(all, { places, allows: { ask, below: false } })
      for (const reader of all) for (const holder of ids) for (const one of ids) for (const two of ids) {
        const tasks = [...new Set([one, two])]
        if (!privacyAllows(reader, { tasks: [...new Set([holder, ...tasks])] }, ctx.byId, PROJECTS)) continue
        told++
        if (cardRefusal(reader, { holder, tasks }, ctx) !== null) broken.push(`${reader.id} reads ${holder} [${tasks}]`)
      }
    }
    expect(told).toBeGreaterThan(500)
    expect(broken).toEqual([])
  })
})

describe('the refusal', () => {
  it('is a 403 private_card that names the holder to ask, and nothing of the card', () => {
    const err = privateCardError(cardRefusal(STRANGER, CARD, CTX)!)
    expect(err).toMatchObject({ code: 'private_card', status: 403, message: 'This card belongs to a private task. Ask that task (holder) for what you need.' })
  })
})

describe('who a request reads as', () => {
  const req = (headers: Record<string, string> = {}) => ({ headers, socket: { remoteAddress: '127.0.0.1' }, ip: '127.0.0.1' }) as never
  afterEach(() => {
    state.sessions = {}
    state.tasks = {}
    state.routines = {}
    setLocalProofModeForTest('off')
    _resetTriggerCallersForTesting()
  })

  it('the user is nobody to judge', async () => {
    setLocalProofModeForTest('enforce')
    expect(await cardReaderOf(req({ 'sec-fetch-site': 'same-origin' }))).toBeNull()
  })

  it('a session reads as its task; one with no task, an unknown one and a deleted task read as none', async () => {
    state.sessions = { 's-1': 'stranger', 's-2': '', 's-3': 'gone' }
    state.tasks = { stranger: STRANGER }
    expect(await cardReaderOf(req({ 'x-walnut-caller-sid': 's-1' }))).toEqual({ sid: 's-1', task: STRANGER })
    for (const sid of ['s-2', 's-3', 's-unknown']) expect(await cardReaderOf(req({ 'x-walnut-caller-sid': sid }))).toEqual({ sid, task: null })
  })

  it('a bare local process that proves nothing reads as no task, never as the user', async () => {
    setLocalProofModeForTest('enforce')
    expect(await cardReaderOf(req())).toEqual({ sid: 'external', task: null })
  })

  it('a trigger check reads as its trigger\'s task', async () => {
    state.tasks = { holder: HOLDER }
    state.routines = { 'trg-1': { enabled: true, check: { host: '__local__' }, checkActsFor: 'holder' } }
    const token = holdRelayTrigger({ kind: 'armed', id: 'trg-1' }, '__local__')!
    expect(await cardReaderOf(req({ 'x-walnut-caller-sid': 'external', [CALLER_TRIGGER_HEADER]: token }))).toEqual({ sid: 'external', task: HOLDER })
  })

  it('a check whose trigger is gone, and a token nobody made, read as no task', async () => {
    const token = holdRelayTrigger({ kind: 'armed', id: 'trg-gone' }, '__local__')!
    for (const t of [token, 'made-up']) expect(await cardReaderOf(req({ 'x-walnut-caller-sid': 'external', [CALLER_TRIGGER_HEADER]: t }))).toEqual({ sid: 'external', task: null })
  })

  it('a session with a task is never read as a trigger\'s, whatever token it sends', async () => {
    state.sessions = { 's-1': 'stranger' }
    state.tasks = { stranger: STRANGER, holder: HOLDER }
    state.routines = { 'trg-1': { enabled: true, check: { host: '__local__' }, checkActsFor: 'holder' } }
    const token = holdRelayTrigger({ kind: 'armed', id: 'trg-1' }, '__local__')!
    expect((await cardReaderOf(req({ 'x-walnut-caller-sid': 's-1', [CALLER_TRIGGER_HEADER]: token })))?.task?.id).toBe('stranger')
  })
})
