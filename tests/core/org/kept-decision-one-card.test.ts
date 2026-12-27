/**
 * A decision a card keeps after a plain reply of the agent (undecided.ts) is that card's for the task's own report too: the
 * report that asks the same one puts it nowhere beside it (card-decision.ts decisionOn, thread-report-ask.ts). 2026-12-26: the
 * card stood in `answered`, so no door knew it held one; the same question stood twice, and he answered one while the other
 * went on asking. The same decision is an id held for certain, or the same question with the same choices word for word.
 * Through the real store, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-one-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { askedOnThreads, asksOwn } from '../../../src/core/org/card-decision.js'
import { askOnNeedsThread, keepAskOnThread, withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const ID = 'th-00000000000a', TWO = 'th-00000000000b', SID = '5e55104a-0000-4000-8000-0000000b0a02'
const Q = 'Larch or oak for the raised bed?', PICKS = ['Larch', 'Oak'], ELSE = 'Pine or cedar for the lid?'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let N = ''

afterAll(async () => { setReplyTag(false); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const by = () => `task:${N}` as const
  const card = (id: string, n: number, min: number): Raw => ({ id, title: `Bed ${n}`, titled: true, state: 'answered', by: by(), tno: n, createdAt: ago(90), updatedAt: ago(80), messages: [
    { id: `tm-00000000000${n}`, at: ago(min), text: `How is bed ${n}?`, via: 'chat', req: n, round: 'A', answer: { text: 'Dug.', at: ago(min - 1) },
      replies: [{ name: 'A1', id: `rp-00000000000${n}`, at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', text: 'Dug.', from: 'answer', placed: true, acted: { at: ago(min - 2), how: 'ack' } }] }] })
  /** `newest`: the card of his last message, where the place rule puts a question of the report. */
  const seed = async (newest = ID, over: Raw = {}) => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [{ ...card(ID, 1, newest === ID ? 60 : 70), ...over }, card(TWO, 2, newest === TWO ? 60 : 70)] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true); setReplyTag(true)
    N = (await addTask({ title: 'Raised beds', project: 'Garden' })).task.id
    await updateTaskRaw(N, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  })
  const threads = async (): Promise<Raw[]> => (await readThreads(N)).threads as Raw[]
  const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
  const node = (patch: Raw, id = ID) => patchThread(N, id, patch as never, by(), { sid: SID, host: '__local__' }, { author: true } as never)
  const plain = (reply = 'The soil came today.', id = ID) => node({ state: 'answered', done: true, reply }, id)
  const ask = (id = ID) => node({ state: 'needs', ask: Q, reply: Q, options: PICKS, user_kind: 'user_own', user_kind_why: 'It is his garden.' }, id)
  const says = (text: string, id = ID) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: id, sid: SID } as never)
  const report = (q: string, id: string, options = PICKS) => ({ state: 'needs', ask: q, ask_id: id, ask_options: options.map((label) => ({ label })), ask_own: { kind: 'user_own', why: 'His garden.' }, at: new Date().toISOString() })
  /** The task's report asks this now, and its status is derived. */
  const reports = async (q: string, id: string, options = PICKS) => {
    await updateTaskRaw(N, { phase: 'NEED_ACTION', status_report: report(q, id, options), user_status: { state: 'needs', source: 'session', ask: q, decision: { id, key: `${id}|` }, options: options.map((label) => ({ label })) } } as never, { source: 'test' })
    await derive()
  }
  /** Every look of the server, until one changes nothing: it must settle. */
  const derive = async () => { for (let i = 0; i < 4; i++) if (!await keepAskOnThread(await getTask(N) as never)) return; throw new Error('the place of the question never settles') }
  /** Every decision asked of him, wherever: what a card keeps or needs, and what the report's place shows on one. */
  const asked = async (): Promise<string[]> => {
    const shown = withHeldAsk(await getTask(N) as never, (await threads()) as never) as Raw[]
    return shown.flatMap((t) => [...(t.heldAsk ? [`report: ${t.heldAsk.ask ?? t.ask}`] : t.state === 'needs' ? [t.ask] : []), ...keptDecisions(t as never).map((r) => r.ask!)]).sort()
  }
  const keptId = async () => keptDecisions(await thread(ID) as never)[0]!.askId!
  const reportAsks = async () => asksOwn((await getTask(N) as Raw).status_report)

  describe.each([['its own card', ID], ['another card', TWO]] as const)('kept, then the report asks the same one, his last words on %s', (_where, newest) => {
    it.each([['by its id', true], ['in the same words under another id', false]] as const)('%s: it stands once, and his answer settles both', async (_how, same) => {
      await seed(newest); await ask(); await plain()
      await reports(Q, same ? await keptId() : 'ask-other1')
      expect(await asked()).toEqual([Q])
      expect((await threads()).filter((t) => t.reportAsk)).toEqual([])
      expect(await reportAsks(), 'the card asks it, not the report').toBe(false)
      await plain('The path is swept.'); await derive()
      expect(await asked(), 'another plain reply leaves it').toEqual([Q])
      await says('Oak'); await derive()
      expect(await asked()).toEqual([])
      expect(await reportAsks(), 'his answer is the report\'s too').toBe(false)
    })
  })

  it.each([['other words', ELSE, ['Pine', 'Cedar']], ['the same words, other choices', Q, ['Larch', 'Pine']]] as const)('kept, then the report asks another decision (%s): both wait', async (_how, q, options) => {
    await seed(TWO); await ask(); await plain()
    await reports(q, 'ask-other2', [...options])
    expect(await asked()).toEqual([Q, `report: ${q}`].sort())
    await says('Oak'); await derive()
    expect(keptDecisions(await thread(ID) as never)).toEqual([])
  })

  it('kept, then the report asks it again by its id with a choice more: the new choice reaches him', async () => {
    await seed(); await ask(); await plain()
    await reports(Q, await keptId(), [...PICKS, 'Cedar'])
    expect((await threads()).flatMap((t) => t.reportAsk?.options ?? [])).toEqual([...PICKS, 'Cedar'])
    await says('Cedar'); await derive()
    expect(await asked()).toEqual([])
  })

  it('a card that holds both already is read as asking once, and his answer settles both', async () => {
    await seed(); await ask(); await plain()
    const id = 'ask-other3', t = await thread(ID)
    const file = (await threads()).map((x) => (x.id === ID ? { ...t, reportAsk: { id, at: ago(1), ask: Q, options: PICKS } } : x))
    // A write of the database to this file may be under way (threads-sync.ts scheduleExport): it would land over the one below.
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: file }))
    await updateTaskRaw(N, { phase: 'NEED_ACTION', status_report: report(Q, id), user_status: { state: 'needs', source: 'session', ask: Q, decision: { id, key: `${id}|` } } } as never, { source: 'test' })
    expect((await thread(ID)).reportAsk?.id).toBe(id)
    expect(await asked(), 'as it is read before any look of the server').toEqual([Q])
    await says('Oak')
    expect(await asked()).toEqual([])
    await derive()
    expect(await asked()).toEqual([])
  })

  it('the report\'s question on its card first, then a plain reply: it waits there, once, until he answers', async () => {
    await seed()
    await reports(Q, 'ask-first1')
    expect(await asked()).toEqual([`report: ${Q}`])
    await plain(); await derive()
    expect((await asked()).length).toBe(1)
    await says('Oak'); await derive()
    expect(await asked()).toEqual([])
  })

  it('the status answer that asks it is stored asking nothing, and the status question lists it with its id', async () => {
    await seed(); await ask(); await plain()
    const task = await getTask(N) as never, id = await keptId()
    expect(askedOnThreads(task, (await threads()) as never)).toEqual([{ ask: Q, thread: ID, id }])
    expect(asksOwn(await askOnNeedsThread(N, report(Q, id) as never))).toBe(false)
    expect(asksOwn(await askOnNeedsThread(N, report(Q, 'ask-other4') as never))).toBe(false)
    expect(asksOwn(await askOnNeedsThread(N, report(ELSE, 'ask-other5', ['Pine', 'Cedar']) as never))).toBe(true)
  })

  it('a card in needs that keeps an older one holds both: the report\'s question is found by either, and only the card\'s own takes its id', async () => {
    await seed(); await ask(); await plain()
    const old = await keptId()
    await node({ state: 'needs', ask: ELSE, reply: ELSE, options: ['Pine', 'Cedar'], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    const own = (await thread(ID)).askId, kept = keptDecisions(await thread(ID) as never).map((r) => r.ask)
    await reports(Q, kept.length ? 'ask-other6' : old)
    expect((await thread(ID)).askId, 'the card asks the lid still, by its own id').toBe(own)
  })
})
