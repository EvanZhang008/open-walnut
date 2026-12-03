/**
 * DaemonConnection.send('start') names long arguments by hash only for a daemon that takes them
 * (start-arg-refs-v1 with hook-files-v1), never for this machine's own daemon, and an older
 * daemon gets the caller's args in full (start-arg-refs.ts): as they were when it files a start's
 * hooks, and with the long hooks packed when it hands the CLI the settings as one argv string
 * (hook-files.ts startParamsFor).
 *
 * Real layer: a real DaemonConnection over a real WebSocket to MockDaemon, which resolves refs and
 * records each start's args as the real daemon's cmdStart reads them, and the bytes on the wire.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { MockDaemon } from '../helpers/mock-daemon.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { START_ARG_REFS_CAPABILITY, ARG_REF_TOKEN, _resetStartArgRefsForTesting } from '../../src/providers/start-arg-refs.js'
import { HOOK_FILES_CAPABILITY, packHookArgs } from '../../src/providers/hook-files.js'

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
// A hook that packs badly, as real hook scripts do not: the packed start stays long on the wire too.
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

  // A daemon without hook-files-v1 hands the CLI its settings as one argv string: its long hooks go packed.
  for (const [cap, sent] of [[START_ARG_REFS_CAPABILITY, argsFor], [HOOK_FILES_CAPABILITY, (sid: string) => packHookArgs(argsFor(sid))]] as const) {
    it(`a daemon without ${cap} gets the caller's args in full, every time${cap === HOOK_FILES_CAPABILITY ? ', the long hooks packed' : ', as they were'}`, async () => {
      const got = await starts(`arg-refs-old-${cap}`, [cap])
      for (const c of got) {
        expect(c.payload.argRefs).toBeUndefined()
        expect(c.wireBytes).toBeGreaterThan(50_000)
        // On the wire, in full: an older daemon would hand a ref or a hook-file flag to the CLI.
        expect(c.wireArgs).toEqual(sent(c.payload.sid as string))
        expect(JSON.stringify(c.wireArgs)).not.toContain(ARG_REF_TOKEN)
        expect(JSON.stringify(c.wireArgs)).not.toContain('--walnut-hook-file')
      }
      expect(got.map((c) => c.payload.args)).toEqual(['s-1', 's-2', 's-3'].map(sent))
    })
  }

  it('the packed start is not the caller\'s: its settings name the same hooks, each long one packed', () => {
    const packed = packHookArgs(argsFor('s-1'))
    expect(packed).not.toEqual(argsFor('s-1'))
    expect(packed.filter((_, i) => i !== 2)).toEqual(argsFor('s-1').filter((_, i) => i !== 2))
    expect(String(packed[2])).toContain('walnut_hook=')
  })

  it("this machine's own daemon gets every start in full", async () => {
    const got = await starts('__local__')
    for (const c of got) {
      expect(c.payload.argRefs).toBeUndefined()
      expect(c.wireBytes).toBeGreaterThan(50_000)
    }
  })
})
