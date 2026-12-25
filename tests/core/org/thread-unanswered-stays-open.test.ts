/**
 * What he asked stays open: his Acknowledge of everything he can read never puts away a thread that still owes him an
 * answer (2026-12-25). Through the store, on both backends. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unanswered-stays'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { requestSwitches } from '../../helpers/request-page.js'

type Raw = Record<string, any>
let NODE = 'node-unanswered', n = 0
const ID = 'th-0b1c2d3e4f01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const reply = (name: string, min: number, text: string, more: Raw = {}): Raw => ({ name, id: `rp-0b1c2d3e4f${name.charCodeAt(0).toString(16)}${name.slice(1).padStart(2, '0')}`.slice(0, 15), at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', text, ...more })
const his = (i: number, min: number, req: number, text: string, more: Raw = {}): Raw => ({ id: `tm-0b1c2d3e4f0${i}`, at: ago(min), text, via: 'chat', req, round: 'A', readsNothing: true, replies: [], ...more })
const put = async (messages: Raw[], more: Raw = {}) => {
  const t = { id: ID, title: 'The greenhouse heater stops at night', titled: true, state: 'answered', createdAt: ago(400), updatedAt: ago(6), messages, ...more } as unknown as OrgThread
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, t] }, out: undefined }))
}
const word = async () => status5Of((await read()) as never, Date.now()).thread

afterAll(async () => { requestSwitches(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-unanswered-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { threads_ack_stays: true } })
    _setThreadsExportEveryForTesting(undefined); _resetThreadsBackendForTesting(db); _forgetNumberMarks(); requestSwitches(true)
  })

  it.each(['ok and who hears the bell', 'and who hears the bell'])('everything he can read acknowledged, a question of his with no answer keeps the thread open: %s', async (text) => {
    await put([his(1, 60, 1, 'can I turn the old alarm off now', { replies: [reply('A1', 40, 'Not yet, wait for one more night.')], answer: { text: 'Not yet, wait for one more night.', at: ago(40), part: true } }), his(2, 5, 1, text)],
      { reply: 'The door has a bell of its own since May.', replyAt: ago(6) })
    const t = await read()
    const names = requestsOf(t).flatMap((r) => r.replies.map((x) => ({ req: r.no!, name: x.name })))
    const out = await store.patchThread(NODE, ID, { ack_replies: names, ack_answers: [{ id: 'tm-0b1c2d3e4f01', at: ago(40) }], ack_skip_stale: true } as never, 'human')
    expect(out.closed).toBeUndefined()
    expect(await word()).toBe('wip')
  })
})
