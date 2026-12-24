/**
 * A reply an older build stored as `working` is read in today's shape from both backends, the JSON files and the Threads
 * database (thread-requests.ts saysAsKept, threads-model.ts, threads-db.ts loadNode), and a read alone writes nothing: the
 * store keeps the old words until a write of that message stores the new ones. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-told-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _dropThreadsCacheForTesting, _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'

const NODE = 'node-told'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const says = async () => (await store.readThreads(NODE)).threads[0]!.messages.flatMap((m) => (m as { replies?: Array<Record<string, any>> }).replies ?? []).map((r) => [r.kind, r.told, r.acted?.how])

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_, onDb) => {
  const file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
  const kept = async (): Promise<string> => (onDb ? (threadsDb().prepare('SELECT body FROM thread_messages WHERE node = ?').all(NODE) as Array<{ body: string }>).map((r) => r.body).join('\n') : fsp.readFile(file, 'utf8'))
  /** The stored replies as the build before kept them. */
  const putBack = async () => {
    const back = (text: string) => { const x = JSON.parse(text) as { threads?: any[]; replies?: any[] }; for (const m of x.threads?.flatMap((t) => t.messages) ?? [x]) for (const r of m.replies ?? []) if (r.told) { delete r.told; r.kind = 'working'; if (r.acted?.how === 'told') delete r.acted } return JSON.stringify(x) }
    if (!onDb) return void await fsp.writeFile(file, back(await fsp.readFile(file, 'utf8')))
    const rows = threadsDb().prepare('SELECT thread_id, seq, body FROM thread_messages WHERE node = ?').all(NODE) as Array<{ thread_id: string; seq: number; body: string }>
    for (const r of rows) threadsDb().prepare('UPDATE thread_messages SET body = ? WHERE node = ? AND thread_id = ? AND seq = ?').run(back(r.body), NODE, r.thread_id, r.seq)
    _dropThreadsCacheForTesting(NODE)
  }

  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(onDb)
    _forgetNumberMarks()
    setThreadsRequests(true)
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('is stored as told, read so from an old store, and his Acknowledge on it is kept', async () => {
    const { thread, message } = await store.fileThreadMessage(NODE, { text: 'Is the bed dug?', via: 'chat', at: ago(9) })
    await store.setThreadAnswers(NODE, new Map([[message.id, { text: 'OK, on it.', at: ago(8), interim: true }]]))
    expect(await says()).toEqual([['update', true, 'told']])
    expect(await kept()).not.toMatch(/"kind": ?"working"/)

    await putBack()
    const old = await kept()
    expect(old).toMatch(/"kind": ?"working"/)
    expect(await says()).toEqual([['update', true, 'told']])
    // Read, and read again: the store holds what the old build wrote.
    expect(await kept()).toBe(old)

    await store.patchThread(NODE, thread.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    expect(await says()).toEqual([['update', true, 'ack']])
    expect(await kept()).not.toMatch(/"kind": ?"working"/)
  })
})
