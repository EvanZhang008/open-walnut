/**
 * A call this host sent its leader whose answer never reached the caller, asked again once the leader is
 * gone (leader-had-core.ts), over a real process manager and the frames its leader answers with: nothing is
 * written here while any forward of the call may have run, and it is written once every one was refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BUN, cleanupFollowerTwins, cmd, connectWs, nextFrameId, spawnFollowerTwin, startMockSession, waitFor, type Daemon } from '../helpers/follower-twin-rig.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { lateRelayRefusal } from '../../src/providers/gateway-core.js'

const HOME = '/fixture/marina-home'
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const CALL = 'oc-gardenbed0001'
type Frame = { relayId: number; sentAtMs: number }
let base = ''
const started: number[] = []

const send = (d: Daemon, waitMs: number): Promise<Record<string, any>> => new Promise((resolve, reject) => {
  const s = net.connect(d.sock)
  let buf = ''
  s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: A, waitMs, args: { name: 'task_send', args: { to: 'mtaskbbbb-0002', text: 'bed 1 is dry', expect_reply: false }, callId: CALL } }) + '\n'))
  s.on('data', (c) => { buf += c; if (buf.includes('\n')) { s.destroy(); resolve(JSON.parse(buf.split('\n')[0]!)) } })
  s.on('error', reject)
})

const refused = (f: Frame) => ({ relayId: f.relayId, error: 'the target is not a task', errorCode: 'internal', api: { status: 400 } })
/** What the leader answered to the forwards it got, and what the same call then hears here. */
const CASES: Array<{ name: string; forwards: number; answers: (asked: Frame[]) => object[]; code: string }> = [
  { name: 'late', forwards: 2, answers: ([one]) => [lateRelayRefusal(one!.relayId, one!.sentAtMs)], code: 'hub_timeout' },
  { name: 'half', forwards: 2, answers: ([, two]) => [refused(two!)], code: 'hub_timeout' },
  { name: 'api504', forwards: 1, answers: ([one]) => [{ ...refused(one!), api: { status: 504 } }], code: 'hub_timeout' },
  { name: 'no', forwards: 1, answers: ([one]) => [refused(one!)], code: 'ok' },
]

describe.skipIf(!BUN)('a call the leader had, by what it answered to each forward', () => {
  beforeAll(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'wlhr-')) })
  afterAll(async () => { await cleanupFollowerTwins(base, started) }, 60_000)

  it.each(CASES)('$name: $forwards forward(s), then $code', async ({ name, forwards, answers, code }) => {
    const d = await spawnFollowerTwin({ base, name, takeoverMs: 8000, quietMs: 8000, beatMs: 1000, started, env: { WALNUT_GATEWAY_TIMEOUT_MS: '1500' } })
    const mac = await connectWs(d.port)
    const asked: Frame[] = []
    mac.on('message', (x) => { const m = JSON.parse(String(x)); if (m.ev === 'gateway-request') asked.push(m) })
    await cmd(mac, { cmd: 'hello', run: 'run-1' })
    expect((await cmd(mac, { cmd: 'leader.configure', home: HOME, walnutId: 'w-marina', backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
    expect((await cmd(mac, { cmd: 'host.slice', slice: {
      v: 1, home: HOME, hash: 'h', asOf: Date.now(), host: 'devbox',
      sessions: [{ sid: A, taskId: 'mtaskaaaa-0001', title: 'Rake' }, { sid: B, taskId: 'mtaskbbbb-0002', title: 'Water' }],
      tasks: [{ id: 'mtaskaaaa-0001', title: 'Rake', phase: 'IN_PROGRESS', project: 'Garden' }, { id: 'mtaskbbbb-0002', title: 'Water', phase: 'IN_PROGRESS', project: 'Garden' }],
      requests: [], boards: [], boardOf: {},
    } })).ok).toBe(true)
    const start = async (sid: string, task: string) => expect((await startMockSession({ base, name: `${name}-${task}`, d, mac, sid, home: HOME, task })).ok).toBe(true)
    await start(A, 'mtaskaaaa-0001')
    const first = send(d, 12_000)
    await waitFor(() => asked.length >= forwards, 15_000, `the call to go ${forwards} time(s)`)
    // Its target runs here only now: while it did, this host would have sent the message itself.
    await start(B, 'mtaskbbbb-0002')
    for (const a of answers(asked)) mac.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', ...a }))
    expect((await first).ok).toBe(false)
    mac.close()
    // The very same call, once this host answers for the leader that went away.
    let again: Record<string, any> = {}
    await vi.waitFor(async () => {
      again = await send(d, 6000)
      expect(JSON.stringify(again)).not.toMatch(/primary server|not connected|unreachable/)
    }, { timeout: 40_000, interval: 1000 })
    expect(again.ok ? 'ok' : again.error.code, JSON.stringify(again)).toBe(code)
    if (code !== 'ok') expect(again.error.message).toContain('before it went away')
  }, 90_000)
})
