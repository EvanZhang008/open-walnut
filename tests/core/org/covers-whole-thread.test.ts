/**
 * What a thread_update with `covers` holds, as its writer names it (src/core/org/covers-scope.ts): a time holds every reply he has not read
 * on the thread up to it, whichever Request it stands in; "#n" holds that Request's alone. A decision that waits keeps its choices, a reply
 * he put aside stays, and the answer names each one up to that time that stays, with why. "#n" names a Request only with a time, so
 * nothing that came after its writer read it is held unseen. Both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-covers-whole-thread'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { unreadHere } from '../../../src/core/org/unread-here.js'
import * as store from '../../../src/core/org/threads-store.js'
import { besideAskNote, unreadBesideAsk } from '../../../src/core/org/ask-beside-reply.js'

type Any = any
const Q = 'Oak, ash or larch for the gate?'
let START = Date.now(), n = 0, NODE = '', T = ''
const ago = (min: number) => new Date(START - min * 60_000).toISOString()

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  beforeEach(async () => {
    START = Date.now(); closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    NODE = `garden-${++n}`; T = `th-0000000c0v${String(n).padStart(2, '0')}`
  })

  /**
   * Five Requests of his, with 2, 1, 1, 2 and 1 replies he has not read; the decision with three choices under #3, and `aside` put aside till
   * tomorrow. `at`: the decision stands instead under #4, which another node numbered 3 (`far`), or under the first post, whose own words he has not read.
   */
  const card = async (aside?: number, at?: 'far' | 'post') => {
    let k = 0
    const messages = [2, 1, 1, 2, 1].map((c, i) => ({
      id: `tm-0000000c0${n}${i + 1}`, at: ago(60 - i * 10), text: `How is bed ${i + 1}?`, via: 'chat', readsNothing: true, req: i + 1, round: 'A',
      replies: [
        ...Array.from({ length: c }, (_, j) => { k++; return { id: `rp-0000000c${n}${k}`, name: `A${j + 1}`, at: ago(59 - i * 10 - j), filedAt: ago(59 - i * 10 - j), kind: 'answer', text: `Bed ${i + 1}, note ${k}.`, from: 'answer', placed: true, ...(k === aside ? { snoozed: { until: new Date(START + 86_400_000).toISOString(), at: ago(30), by: 'human' } } : {}) } }),
        ...(i === (at === 'far' ? 3 : at ? -1 : 2) ? [{ id: `rp-0000000c${n}99`, name: `A${c + 1}`, at: ago(35), filedAt: ago(35), kind: 'ask', text: Q, ask: Q, askId: 'ask-gate', options: ['Oak', 'Ash', 'Larch'], from: 'ask', placed: true }] : []),
      ],
      ...(at === 'far' && i === 3 ? { req: 3, reqNode: 'garden-far' } : {}),
    }))
    const post = at === 'post' ? { opener: { text: 'The garden plan.', at: ago(80), from: 'node', by: `task:${NODE}`, replies: [
      { id: `rp-0000000c${n}99`, name: 'A1', at: ago(78), filedAt: ago(78), kind: 'ask', text: Q, ask: Q, askId: 'ask-gate', options: ['Oak', 'Ash', 'Larch'], from: 'ask', placed: true },
    ] } } : {}
    const thread = { id: T, reply: Q, ...post, title: 'The garden', titled: true, state: 'needs', ask: Q, askId: 'ask-gate', needsAt: ago(at === 'post' ? 78 : at === 'far' ? 25 : 35), options: ['Oak', 'Ash', 'Larch'].map((label) => ({ label })), userKind: { kind: 'user_own', why: 'The garden is his' }, createdAt: ago(90), updatedAt: ago(5), messages }
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [thread] }))
    // One put aside is not his to read till then.
    expect(unreadHere(await now(), Date.now()).read).toHaveLength((aside ? 6 : 7) + (at === 'post' ? 1 : 0))
  }
  const now = async (): Promise<Any> => (await store.readThreads(NODE)).threads.find((t) => t.id === T)
  /** The replies not handled, by Request and name: `*` the new one, `?3` a decision with three choices. */
  const left = async () => (await now()).messages.flatMap((m: Any) => (m.replies ?? []).filter((r: Any) => !r.acted).map((r: Any) => `#${m.req} ${r.name}${r.kind === 'ask' ? `?${r.options?.length ?? 0}` : r.text.startsWith('All') ? '*' : ''}`))
  const write = async (patch: Any) => {
    let note = ''
    await store.patchThread(NODE, T, patch, `task:${NODE}` as never, undefined, { noteOut: (x: string) => { note = x } })
    return note
  }
  const newest = async () => unreadHere(await now(), Date.now()).read.at(-1)!.at

  it('a time holds every unread reply up to it, in each Request; the decision keeps its three choices', async () => {
    await card()
    const note = await write({ reply: 'All that counts of the five beds.', covers: await newest() })
    expect(await left()).toEqual(['#3 A2?3', '#5 A2*'])
    expect(unreadHere(await now(), Date.now()).read.map((x) => x.text)).toEqual(['All that counts of the five beds.'])
    expect((await now()).state).toBe('needs')
    expect(note).toBe('covers: 7 he had not read are held by that reply now. Not held: #3 A2 (a decision that waits on him).')
  })

  it('the same with the decision put again (decision "same"): every Request, not that one alone', async () => {
    await card()
    await write({ reply: `${Q} All that counts of the five beds.`, state: 'needs', decision: 'same', covers: await newest() })
    expect((await left()).filter((x) => !x.includes('?'))).toEqual([])
    expect((await left()).filter((x) => x.includes('?'))).toEqual([expect.stringMatching(/\?3$/)])
  })

  it('a reply he put aside stays, and is named with why', async () => {
    await card(3)
    const note = await write({ reply: 'All that counts of the five beds.', covers: await newest() })
    expect(await left()).toEqual(['#2 A1', '#3 A2?3', '#5 A2*'])
    expect(note).toBe('covers: 6 he had not read are held by that reply now. Not held: #2 A1 (he put it aside); #3 A2 (a decision that waits on him).')
  })

  it('"#n <time>" holds that Request alone, and names the others it leaves', async () => {
    await card()
    const note = await write({ reply: 'All of bed 1.', covers: `#1 ${ago(58)}` })
    expect(await left()).toEqual(['#1 A3*', '#2 A1', '#3 A1', '#3 A2?3', '#4 A1', '#4 A2', '#5 A1'])
    // Those of other Requests came after that time: none of them is named.
    expect(note).toBe('covers: 2 he had not read are held by that reply now.')
  })

  it('"#n" with no time, or that is no message of his there, is refused, and nothing changes', async () => {
    await card()
    await expect(write({ reply: 'All of bed 1.', covers: '#1' })).rejects.toThrow(`covers names #1 with no time. Read what he has not read there (thread_get {"id":"${T}","unread":true}) and send "covers": "#1 ${ago(58)}".`)
    await expect(write({ reply: 'All of it.', covers: `#9 ${ago(58)}` })).rejects.toThrow(/covers names #9, no message of his/)
    expect(unreadHere(await now(), Date.now()).read).toHaveLength(7)
  })

  it.each([['under a message whose number another node gave too', 'far']] as const)('a decision %s: the note names its Request by id, and that call holds it alone', async (_what, at) => {
    await card(undefined, at)
    const ids = async () => unreadHere(await now(), Date.now()).read.map((x) => x.id)
    const before = await ids(), beside = unreadBesideAsk(await now(), Date.now())!.unread.map((x) => x.id)
    expect(beside.length).toBeGreaterThan(0)
    const note = besideAskNote(await now(), undefined, Date.now())!
    const { covers } = JSON.parse(/thread_update (\{.*?\})/.exec(note)![1]!) as { covers: string }
    expect(covers).toMatch(at === 'far' ? new RegExp(`^tm-0000000c0${n}4 `) : /^opener /)
    const told = await write({ covers })
    expect(told).toMatch(new RegExp(`^covers: ${beside.length} he had not read`))
    // What he has not read in the other Requests is as it was.
    expect(await ids()).toEqual(before.filter((x) => !beside.includes(x)))
    expect(besideAskNote(await now(), undefined, Date.now())).toBeUndefined()
  })

  it('a Request named by his message id holds it alone; one that came after that time is not held unseen', async () => {
    await card()
    await expect(write({ reply: 'All of bed 4.', covers: `tm-0000000c0${n}4 ${ago(29)}` })).rejects.toThrow(/a reply he has not read came after/)
    const note = await write({ reply: 'All of bed 4.', covers: `tm-0000000c0${n}4 ${ago(28)}` })
    expect(await left()).toEqual(['#1 A1', '#1 A2', '#2 A1', '#3 A1', '#3 A2?3', '#4 A3*', '#5 A1'])
    expect(note).toMatch(/^covers: 2 he had not read are held by that reply now\./)
  })
})
