/**
 * Each memory sample names who changed threads (`threadsWritesBy`, src/core/org/threads-sync.ts
 * noteThreadsWrite): each change gives its node's readers a new list, so many views computed again
 * begin with a question this line answers.
 *
 * Pinned: a write is counted for its caller, in the database and on the JSON files; so are the sweep's
 * delete and a file changed outside and read back in; a write that changed nothing is not. The counts
 * are since the server started: a second sample says them again.
 *
 * Real: the threads store on both backends, the sweep, the memory sample.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-writes-by'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { SAMPLE_EVERY_MS, sampleMemory } from '../../../src/core/observability/memory-ledger.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'

const ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString()
const file = (node: string) => store.fileThreadMessage(node, { text: 'Mulch the bed', via: 'chat', at: ago(0) })
let sampleAt = Date.now()
/** The callers the next memory sample names, each with its count. */
function writers(): Array<[string, number]> {
  const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {})
  try {
    sampleMemory(sampleAt += SAMPLE_EVERY_MS)
    const said = (info.mock.calls.find((c) => c[0] === 'memory sample')?.[1] as Record<string, unknown>)?.threadsWritesBy
    return String(said ?? '').split(' ').filter(Boolean).map((s) => [s.slice(0, s.lastIndexOf('=')), Number(s.slice(s.lastIndexOf('=') + 1))])
  } finally { info.mockRestore() }
}
const count = (caller: RegExp) => writers().filter(([who]) => caller.test(who)).reduce((n, [, times]) => n + times, 0)
async function onDatabase(on: boolean): Promise<void> {
  _resetThreadsBackendForTesting(on)
  expect(await useThreadsDb()).toBe(on)
}

beforeAll(async () => {
  await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await onDatabase(true)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('counts a write for its caller, again on the next sample, and none that changed nothing', async () => {
  await file('bed-a')
  await store.writeThreadsFor('bed-a', (cur) => ({ file: cur, out: null }))
  expect(count(/^dbMutateThreads<.*fileThreadMessage/)).toBe(1)
  expect(count(/^dbMutateThreads<.*fileThreadMessage/)).toBe(1)
  expect(count(/writeThreadsFor/)).toBe(0)
})

it('counts a file changed outside and read back in, and the pass that marks a closed parent', async () => {
  const closed = {
    id: 'th-0000000000a1', title: 'Weed the bed', state: 'answered', reply: 'Weeded.', replyAt: ago(20), createdAt: ago(20), updatedAt: ago(20), by: 'human',
    messages: [{ id: 'tm-old', at: ago(20), text: 'Weed it', via: 'chat' }], closed: { how: 'acked', at: ago(15), by: 'human' },
  }
  const under = { ...closed, id: 'th-0000000000a2', messages: [{ id: 'tm-under', at: ago(20), text: 'Water it', via: 'chat' }], closed: undefined, branchOf: { id: 'th-0000000000a1', by: 'human', at: ago(19), via: 'moved' } }
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', 'bed-out.json'), JSON.stringify({ version: 1, taskId: 'bed-out', threads: [closed, under] }))
  await store.readThreads('bed-out')
  expect(count(/^syncFromJson/)).toBe(1)
  expect(await store.markClosedThreads()).toBe(1)
  expect(count(/^markClosedThreads/)).toBe(1)
})

it('counts a write on the JSON files for its caller, and none that changed nothing', async () => {
  await onDatabase(false)
  await file('bed-json')
  await store.writeThreadsFor('bed-json', (cur) => ({ file: cur, out: null }))
  expect(count(/^fileThreadMessage/)).toBe(1)
  expect(count(/writeThreadsFor/)).toBe(0)
})
