/**
 * The MockDaemon answers every command the Hosts page reads a host with, and names the machine the
 * test runs on (tests/helpers/mock-daemon-host-reads.ts).
 *
 * 2026-12-15 (GitHub main CI run 49458555368, host-exec-grants.spec.ts:142, red alone too): the
 * browser fixture's `__local__` has two daemons, the MockDaemon and the isolated real local daemon,
 * and the fleet reads the first one connected. The MockDaemon advertised host-vitals-v1 and
 * host-facts-v1 but answered both "unknown command", so when it connected first the local card had no
 * reading, and its name came from the server's pinned platform ("This Mac") instead of the machine's
 * own ("This computer" on the Linux runner). The 12-14 run's browser shard failed the same way.
 *
 * Guarded here: every `send('<command>'` in the fleet's source (src/core/hosts/fleet*.ts) is a command
 * the MockDaemon answers, its capability advertised, with the answer the fleet takes (askVitals needs
 * `stats` and `history`; the profile probe needs `os`), on this machine's platform. A new command the
 * fleet starts to send fails here until the MockDaemon answers it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocket } from 'ws'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { MOCK_HOST_READ_COMMANDS } from '../helpers/mock-daemon-host-reads.js'
import { ADVERTISED_DAEMON_CAPABILITIES } from '../../src/providers/daemon-capabilities.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const HOSTS_DIR = path.join(REPO, 'src/core/hosts')

/** Every daemon command the fleet's source sends: `.send('host.vitals', ...)`. */
function fleetCommands(): string[] {
  const files = fs.readdirSync(HOSTS_DIR).filter((f) => /^fleet[\w-]*\.ts$/.test(f))
  const out = new Set<string>()
  for (const f of files) {
    const text = fs.readFileSync(path.join(HOSTS_DIR, f), 'utf8')
    for (const m of text.matchAll(/\.send\(\s*['"`]([a-z][\w-]*\.[\w.-]+)['"`]/g)) out.add(m[1]!)
  }
  return [...out].sort()
}

let daemon: MockDaemon
let ws: WebSocket
const frames: Array<Record<string, unknown>> = []
let nextId = 1

async function request(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++
  ws.send(JSON.stringify({ id, ...cmd }))
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const reply = frames.find((f) => f.id === id)
    if (reply) return reply
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`no reply to ${String(cmd.cmd)}`)
}

beforeAll(async () => {
  daemon = await createMockDaemon()
  ws = new WebSocket(`ws://127.0.0.1:${daemon.port}`)
  ws.on('message', (data) => { frames.push(JSON.parse(String(data)) as Record<string, unknown>) })
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
})

afterAll(async () => {
  ws?.close()
  await daemon?.stop()
})

describe('the MockDaemon answers what the Hosts page reads a host with', () => {
  it('finds the fleet\'s commands (a scan that finds none proves nothing)', () => {
    expect(fleetCommands()).toEqual(expect.arrayContaining(['host.facts', 'host.vitals']))
  })

  it('every command the fleet sends is one it answers', () => {
    expect(fleetCommands().filter((c) => !(MOCK_HOST_READ_COMMANDS as readonly string[]).includes(c))).toEqual([])
  })

  it('advertises their capabilities, so the fleet asks it', () => {
    expect(ADVERTISED_DAEMON_CAPABILITIES).toEqual(expect.arrayContaining(['host-vitals-v1', 'host-facts-v1']))
  })

  it.each(fleetCommands())('%s answers, on this machine', async (cmd) => {
    const reply = await request({ cmd, days: 30 })
    expect(reply.ok, String(reply.error)).toBe(true)
    if (cmd === 'host.facts') {
      expect((reply.os as { platform?: string } | undefined)?.platform).toBe(process.platform)
      // It runs no program: it lives in the test's process, where a spawn holds that server's loop.
      expect(Object.values(reply.tools as Record<string, unknown>).filter((v) => v !== null)).toEqual([])
    }
    if (cmd === 'host.vitals') {
      expect(reply.stats).toBeTruthy()
      expect(reply.history).toBeTruthy()
    }
  }, 30_000)
})
