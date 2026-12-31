/**
 * Whether what a host journaled while this server was away is taken (daemon-connection.ts journalTaken): what a
 * stop owed for a completed task waits for (core/sessions/task-complete-stop.ts). Asked right as the link comes up
 * it is not, also before the drain the connect starts counts as running; a drain that is late or failed is no yes.
 *
 * A real link to a mock host; only the drain itself is made up.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-journal-taken'))
const drain = vi.hoisted(() => ({ asked: 0, next: async (): Promise<void> => {} }))
vi.mock('../../src/core/offline-handover.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/offline-handover.js')>()),
  runOfflineHandover: async () => { drain.asked++; await drain.next(); return { rounds: 0, records: 0, imported: 0, settled: 0, replayed: 0, skipped: 0, failed: 0 } },
}))

// Loaded with the file, never inside a case (offline-drain-same-daemon.test.ts).
import '../../src/core/offline-handover.js'
import '../../src/core/host-slice.js'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { updateConfig, getConfig } from '../../src/core/config-manager.js'
import { linkTarget } from '../../src/core/hosts/link.js'

let daemon: MockDaemon
let conn: DaemonConnection
beforeEach(async () => {
  drain.asked = 0
  drain.next = async () => {}
  await updateConfig({ hosts: { devbox: { hostname: 'devbox.example' } } } as never)
  daemon = new MockDaemon()
  await daemon.start()
  conn = new DaemonConnection('devbox', linkTarget('devbox', await getConfig()))
})
afterEach(async () => {
  conn.disconnect()
  await daemon.stop()
})
const connect = () => conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)

it('is no while the drain of the connect goes on, and yes once it is over', async () => {
  let over = () => {}
  const going = new Promise<void>((r) => { over = r })
  drain.next = () => going
  await connect()
  expect(await conn.journalTaken(100)).toBe(false)
  const waits = conn.journalTaken(30_000)
  over()
  expect(await waits).toBe(true)
  expect(await conn.journalTaken(30_000)).toBe(true)
  expect(drain.asked).toBe(1)
})

it('is no when the drain failed, and it is taken by the next ask', async () => {
  drain.next = async () => { throw new Error('tunnel closed') }
  await connect()
  expect(await conn.journalTaken(30_000)).toBe(false)
  drain.next = async () => {}
  expect(await conn.journalTaken(30_000)).toBe(true)
})
