/**
 * A correction folds the wrong answer he has not read, wherever his newest message stands on the card: written while his
 * newest message is in another Request, replaces="#1 A2" files it under #1, by the answer it corrects, so A2 is no longer his
 * to read and the correction is. One he had read stays as it was. Made-up garden data, on both stores.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-correction-other-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import * as store from '../../../src/core/org/threads-store.js'

let START = Date.now()
const ago = (min: number) => new Date(START - min * 60_000).toISOString()
const BED = 'th-00000000de01', OLD = 'tm-0000000de01'
const A2 = 'Larch suits it if it is treated first.'
const FIXED = 'Larch rots in the wet bed even when treated; oak lasts there.'
let n = 0

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

type Reply = { id?: string; name: string; kind: string; text: string; acted?: unknown; replaces?: string }

async function correct(seen: boolean) {
  const task = `garden-${++n}`
  const replies = [
    { id: 'rp-0000000de01', name: 'A1', at: ago(39), filedAt: ago(39), kind: 'answer', text: 'Larch suits the wet bed.', from: 'answer', placed: true, acted: { how: 'ack', at: ago(38) } },
    { id: 'rp-0000000de02', name: 'A2', at: ago(30), filedAt: ago(30), kind: 'answer', text: A2, from: 'answer', placed: true, replaces: 'A1', ...(seen ? { acted: { how: 'ack', at: ago(29) } } : {}) },
  ]
  const bed = { id: BED, title: 'Wet bed', titled: true, state: 'working', createdAt: ago(90), updatedAt: ago(5), messages: [
    { id: OLD, at: ago(40), text: 'What wood for the wet bed?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: A2, at: ago(30) }, replies },
    { id: 'tm-0000000de02', at: ago(10), text: 'And when do we start the path?', via: 'chat', readsNothing: true, req: 2, round: 'A' },
  ] }
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${task}.json`), JSON.stringify({ version: 1, taskId: task, threads: [bed] }))
  const reply = `<walnut-card open="${BED}"/>\n${FIXED}\n<walnut-card thread="${BED}" state="done" replaces="#1 A2"/>`
  await applyReplyCards({ task: { id: task, title: 'Beds', threads_on: true }, sessionId: `sid-${task}`, reply, replies: [reply], endedAt: ago(1), turn: { after: ago(9), upTo: ago(1) } } as never)
  const t = (await store.readThreads(task)).threads.find((x) => x.id === BED)! as unknown as { messages: Array<{ id: string; replies?: Reply[] }> }
  const under = (id: string) => t.messages.find((m) => m.id === id)?.replies ?? []
  return { t, under, s: status5Of(t as never, Date.now()) }
}

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  beforeEach(async () => {
    START = Date.now(); closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards()
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  })

  it('his newest message in #2, the correction names #1 A2 he has not read: it stands by A2, and A2 is his to read no more', async () => {
    const { under, s } = await correct(false)
    const fix = under(OLD).find((r) => r.text === FIXED)
    expect([fix?.kind, fix?.replaces, !!fix?.acted]).toEqual(['answer', 'A2', false])
    expect(under('tm-0000000de02').some((r) => r.text === FIXED)).toBe(false)
    // By the replies' ids: the correction is his to read, the answer it corrects counts as acknowledged.
    expect([s.messages[fix!.id!], s.messages['rp-0000000de02']]).toEqual(['read', 'acknowledged'])
  })

  it('one he had read stays read, the correction after it is his to read', async () => {
    const { under } = await correct(true)
    const all = under(OLD)
    expect(all.find((r) => r.name === 'A2')?.acted).toMatchObject({ how: 'ack' })
    const fix = all.find((r) => r.text === FIXED)
    expect([fix?.replaces, !!fix?.acted]).toEqual(['A2', false])
  })
})
