/**
 * A plugin the person installed writes with `walnut.http.fetch` (core/plugins/server-api.ts). On the leader, once it held
 * that plugin for another machine, a write under a send id the plugin names is counted in the counter that counts that
 * machine's sends (outward-send.ts), so one send id goes out once: on a leader with no leader switch (the solo send ledger,
 * whose account doors are not guarded) and under a permit. Through the real server api and a local service; fake names only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-installed-fetch'))

const fs = await import('node:fs')
const path = await import('node:path')
const http = await import('node:http')
const doors = await import('../../../src/core/leader/switch/doors.js')
const { noteBackendHeld, backendRecordFile, _forgetBackendRecordForTesting } = await import('../../../src/core/plugins/backend-record.js')
const { _forgetSoloSendLedgersForTest, currentSendCounter } = await import('../../../src/core/leader/switch/boot.js')
const { soloLedgerFile } = await import('../../../src/core/leader/switch/local-sends.js')
const { _resetServerRoleForTesting } = await import('../../../src/core/server-role.js')
const { PluginContext } = await import('../../../src/core/plugins/plugin-context.js')
const { createServerPluginApi } = await import('../../../src/core/plugins/server-api.js')
const { IntegrationRegistry } = await import('../../../src/core/integration-registry.js')
const { createTestPluginApi } = await import('../plugin-test-utils.js')
const { WALNUT_HOME } = await import('../../../src/constants.js')

const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn() } as never

let server: import('node:http').Server
let posts = 0
let base = ''
let context: InstanceType<typeof PluginContext> | null = null

const reset = () => {
  _forgetSoloSendLedgersForTest()
  fs.rmSync(backendRecordFile(), { force: true }); _forgetBackendRecordForTesting()
  fs.rmSync(soloLedgerFile(WALNUT_HOME), { force: true })
}

function apiOf(id: string) {
  context = new PluginContext({ id, dataDir: path.join(WALNUT_HOME, 'plugin-data', id), logger })
  const { api: legacyApi, collected } = createTestPluginApi({ id, name: id })
  return createServerPluginApi({ context, pluginName: id, legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry() })
}

/** Two tries of one write under one send id: what each did. */
async function twice(api: ReturnType<typeof apiOf>, sendId: string | undefined): Promise<string[]> {
  const out: string[] = []
  for (let i = 0; i < 2; i++) {
    try {
      await api.http.fetch(`${base}/issue`, { method: 'POST', body: '{}', ...(sendId ? { sendId } : {}) })
      out.push('sent')
    } catch (err) {
      out.push(/never sent again/.test((err as Error).message) ? 'refused as sent' : `refused: ${(err as Error).message}`)
    }
  }
  return out
}

beforeEach(async () => {
  _resetServerRoleForTesting(); reset()
  posts = 0
  server = http.createServer((req, res) => { if (req.method === 'POST') posts++; res.end('ok') })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterEach(async () => {
  doors.setOutwardDoorChecker(null); doors.setOutwardSender(null)
  // The ledger writes its file after each change: let this test's writes land before the next test looks.
  if (fs.existsSync(soloLedgerFile(WALNUT_HOME))) await ((await currentSendCounter())?.runtime as unknown as { settled?(): Promise<void> } | undefined)?.settled?.()
  await new Promise<void>((r) => server.close(() => r()))
  await context?.dispose().catch(() => undefined); context = null
  reset()
})

describe('an installed plugin\'s named write on the leader, once it ran on another machine', () => {
  it('a leader with no leader switch: the second try under the same send id is refused, and the service saw one', async () => {
    noteBackendHeld('acme', 'host-a')
    expect(await twice(apiOf('acme'), 'create:t1')).toEqual(['sent', 'refused as sent'])
    expect(posts).toBe(1)
    expect(fs.existsSync(soloLedgerFile(WALNUT_HOME))).toBe(true)
  })

  it('under a permit: the same, counted by the permit', async () => {
    const ledger = new Map<string, string>()
    doors.setOutwardDoorChecker(() => {}, () => true)
    doors.setOutwardSender({
      begin: async (_k: string, opId: string) => { const k = ledger.get(opId); if (k) throw doors.doorRefusal(`op ${opId} is ${k} already: never sent again`, k as 'sent'); ledger.set(opId, 'sending') },
      report: (opId: string, o: string) => { if (o !== 'unknown') ledger.set(opId, o) },
    })
    noteBackendHeld('acme', 'host-a')
    expect(await twice(apiOf('acme'), 'create:t2')).toEqual(['sent', 'refused as sent'])
    expect(posts).toBe(1)
    expect(ledger.get('plugin-backend:acme:create:t2')).toBe('sent')
  })

  it('as before: a plugin never placed, or a write with no send id, goes each time uncounted', async () => {
    expect(await twice(apiOf('beta'), 'create:t3')).toEqual(['sent', 'sent'])
    noteBackendHeld('acme', 'host-a')
    expect(await twice(apiOf('acme'), undefined)).toEqual(['sent', 'sent'])
    expect(posts).toBe(4)
    expect(fs.existsSync(soloLedgerFile(WALNUT_HOME))).toBe(false)
  })
})
