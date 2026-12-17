/**
 * DaemonConnection.send('start') names long arguments by hash only for a daemon that takes them
 * (start-arg-refs-v1 with hook-files-v1), never for this machine's own daemon; a daemon without
 * start-arg-refs-v1 gets the caller's args in full, as they were (start-arg-refs.ts); and a daemon
 * from before hook-files-v1 gets no start at all: it would hand the CLI every hook in one argv
 * string, which they no longer fit, so the start is refused with how that host updates and the
 * refusal starts the update (hook-files.ts, DaemonConnection.startNeedsNewerServer).
 *
 * Real layer: a real DaemonConnection over a real WebSocket to MockDaemon, which resolves refs and
 * records each start's args as the real daemon's cmdStart reads them, and the bytes on the wire.
 */
import os from 'node:os'
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { pushHostSpawnTemplate } from '../../src/providers/spawn-template.js'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { classifyDeliveryFailure } from '../../src/providers/delivery-failure.js'
import { START_ARG_REFS_CAPABILITY, ARG_REF_TOKEN, _resetStartArgRefsForTesting } from '../../src/providers/start-arg-refs.js'
import { HOOK_FILES_CAPABILITY } from '../../src/providers/hook-files.js'

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
// A long hook, as every session carries.
const HOOK = Array.from({ length: 6_000 }, (_, i) => ((i * 2654435761) >>> 0).toString(36)).join(' ')
const SETTINGS = JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: HOOK }] }] } })
const PROMPT = 'p'.repeat(20_000)
const argsFor = (sid: string) => ['claude', '--settings', SETTINGS, '--append-system-prompt', PROMPT, '--resume', sid]

describe('DaemonConnection start with argument refs', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection | null = null

  beforeEach(async () => {
    _resetStartArgRefsForTesting()
    daemon = new MockDaemon()
  })

  afterEach(async () => {
    try { conn?.disconnect() } catch { /* best effort */ }
    conn = null
    await daemon.stop()
  })

  async function starts(host: string, omit: string[] = []) {
    daemon.omitCapabilities(omit)
    await daemon.start()
    conn = new DaemonConnection(host, TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    for (const sid of ['s-1', 's-2', 's-3']) {
      const r = await conn.send('start', { sid, cwd: '/tmp', message: '', args: argsFor(sid) })
      expect(r.ok).toBe(true)
    }
    return daemon.getCommandHistory().filter((c) => c.cmd === 'start')
  }

  it('a daemon that takes refs gets the long arguments once, and records the inline args every time', async () => {
    const got = await starts('arg-refs-new')
    expect(got.map((c) => c.payload.args)).toEqual(['s-1', 's-2', 's-3'].map(argsFor))
    expect(got[0].wireBytes).toBeGreaterThan(50_000)
    expect(got[1].wireBytes).toBeLessThan(2_000)
    expect(got[2].wireBytes).toBeLessThan(2_000)
  })

  it(`a daemon without ${START_ARG_REFS_CAPABILITY} gets the caller's args in full, every time, as they were`, async () => {
    const got = await starts('arg-refs-old', [START_ARG_REFS_CAPABILITY])
    for (const c of got) {
      expect(c.payload.argRefs).toBeUndefined()
      expect(c.wireBytes).toBeGreaterThan(50_000)
      // On the wire, in full: an older daemon would hand a ref to the CLI.
      expect(c.wireArgs).toEqual(argsFor(c.payload.sid as string))
      expect(JSON.stringify(c.wireArgs)).not.toContain(ARG_REF_TOKEN)
    }
    expect(got.map((c) => c.payload.args)).toEqual(['s-1', 's-2', 's-3'].map(argsFor))
  })

  // 2026-12-17: such a daemon got the long hooks packed in its one settings string, 120 KB at most, and
  // that string was the ceiling of every hook (113.6 KB of it used). It starts no session now.
  for (const omit of [[HOOK_FILES_CAPABILITY], [HOOK_FILES_CAPABILITY, START_ARG_REFS_CAPABILITY]]) {
    it(`a daemon without ${omit.join(' and ')} gets no start: refused with how the host updates, and the need is noted`, async () => {
      daemon.omitCapabilities(omit)
      await daemon.start()
      conn = new DaemonConnection('hooks-old', TARGET)
      await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
      const needs: string[] = []
      const note = conn.noteCapabilityNeed.bind(conn)
      conn.noteCapabilityNeed = (cap: string) => { needs.push(cap); note(cap) }
      for (const sid of ['s-1', 's-2']) {
        const err = await conn.send('start', { sid, cwd: '/tmp', message: '', args: argsFor(sid) }).then(() => null, (e: unknown) => e)
        expect(err).toBeInstanceOf(Error)
        expect((err as Error).message).toBe(conn.startNeedsNewerServer())
        expect((err as Error).message).toMatch(/^Starting a session on hooks-old needs a newer Walnut server there: /)
        // Retried by the delivery queue once the host updated, never parked for good (delivery-failure.ts).
        expect(classifyDeliveryFailure(err)).toMatchObject({ kind: 'transient' })
      }
      // Nothing of a start reached the daemon: no session without its guards, and none with them packed.
      expect(daemon.getCommandHistory().filter((c) => c.cmd === 'start')).toEqual([])
      expect(needs).toEqual([HOOK_FILES_CAPABILITY, HOOK_FILES_CAPABILITY])
      // Any other command still goes: the daemon is served, only a session start waits for its update.
      expect((await conn.send('ping', {})).ok).toBe(true)
      // The template pushes get the link's own handle: nothing is sent, and the link notes the need
      // (2026-12-17 review: the handle carried no noteCapabilityNeed, so a host that only takes templates never updated early).
      needs.length = 0
      expect(await pushHostSpawnTemplate(conn.hostServerHandle(), { home: os.tmpdir(), hostKey: 'hooks-old', cwd: os.tmpdir() })).toBe(false)
      expect(needs).toEqual([HOOK_FILES_CAPABILITY])
      expect(daemon.getCommandHistory().filter((c) => c.cmd === 'leader.spawnTemplate')).toEqual([])
    })
  }

  it("this machine's own daemon gets every start in full", async () => {
    const got = await starts('__local__')
    for (const c of got) {
      expect(c.payload.argRefs).toBeUndefined()
      expect(c.wireBytes).toBeGreaterThan(50_000)
    }
  })
})
