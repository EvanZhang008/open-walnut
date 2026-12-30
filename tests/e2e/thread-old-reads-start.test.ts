/**
 * A real server's first start on threads the release before wrote: it marks what he had read by the time of a later message of his, by
 * itself, and keeps that it is done (src/core/org/thread-old-reads.ts); its next start changes nothing. Mocked: constants.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-old-reads-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { at, card, his, next, slot } from '../helpers/marked-cards.js'

const NODE = 'garden-beds', stateFile = path.join(WALNUT_HOME, 'org', 'threads-old-reads.json')
const left = async () => (JSON.parse(await fsp.readFile(stateFile, 'utf8')) as { left: string[] }).left
const answered = async () => (await readThreads(NODE)).threads.map((t) => t.messages[0]!.readAt)

beforeAll(async () => {
  await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [card(1, [his(1, 1, slot(2, 'The gate is oiled.')), next(2, 10)])] }))
}, 60_000)
afterAll(async () => { await stopServer() })

it('the first start marks it with nobody asking, and the second leaves it', async () => {
  await startServer({ port: 0, dev: true })
  await vi.waitFor(async () => expect(await left()).toEqual([]), { timeout: 30_000, interval: 100 })
  expect(await answered()).toEqual([at(10)])
  await stopServer()
  const was = await fsp.readFile(stateFile, 'utf8')
  await startServer({ port: 0, dev: true })
  expect(await answered()).toEqual([at(10)])
  expect(await fsp.readFile(stateFile, 'utf8')).toBe(was)
}, 120_000)
