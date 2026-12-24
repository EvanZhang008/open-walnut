/**
 * A reply as another build left it is read the same from the JSON files and from the Threads database: both pass every
 * stored message through one reader (thread-requests.ts normalizeRequestFields; threads-model.ts, threads-db.ts
 * loadNode). The database read its rows as they were, so what the reader takes off or maps was so on the files alone.
 * A temp home; invented garden data.
 */
import { afterAll, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-shape'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _dropThreadsCacheForTesting, _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'

const NODE = 'node-shape'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const replies = async () => (await store.readThreads(NODE)).threads[0]!.messages.flatMap((m) => (m as { replies?: Array<Record<string, any>> }).replies ?? [])

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it.each([['the JSON files', false], ['the Threads database', true]] as const)('a field no build reads is off the reply on %s', async (_, onDb) => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(undefined)
  _resetThreadsBackendForTesting(onDb)
  _forgetNumberMarks()
  setThreadsRequests(true)
  expect(await useThreadsDb()).toBe(onDb)
  const { message } = await store.fileThreadMessage(NODE, { text: 'Is the bed dug?', via: 'chat', at: ago(9) })
  await store.setThreadAnswers(NODE, new Map([[message.id, { text: 'It is dug.', at: ago(8) }]]))
  const was = await replies()
  expect(was).toHaveLength(1)

  const broken = (text: string) => { const x = JSON.parse(text) as { threads?: any[]; replies?: any[] }; for (const m of x.threads?.flatMap((t) => t.messages) ?? [x]) for (const r of m.replies ?? []) r.for = 'the first one'; return JSON.stringify(x) }
  const file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
  if (onDb) {
    for (const r of threadsDb().prepare('SELECT thread_id, seq, body FROM thread_messages WHERE node = ?').all(NODE) as Array<{ thread_id: string; seq: number; body: string }>) threadsDb().prepare('UPDATE thread_messages SET body = ? WHERE node = ? AND thread_id = ? AND seq = ?').run(broken(r.body), NODE, r.thread_id, r.seq)
    _dropThreadsCacheForTesting(NODE)
  } else await fsp.writeFile(file, broken(await fsp.readFile(file, 'utf8')))
  expect(await replies()).toEqual(was)
})
