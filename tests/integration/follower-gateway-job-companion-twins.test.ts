/**
 * A plugin job's call while the cloud companion leads, on a REAL standalone daemon process
 * (daemon-standalone.ts sendPluginJobGatewayRequest, follower-gateway-core.ts routeJob):
 *
 *   test as the Mac ==trusted WS (no auto pong)==> daemon <==bridge== companion (this process:
 *     leader.configure {backup}, bridge.configure,      a /bridge server; its link claims the
 *     server.configure, jobs.configure                  lead with leader.claim)
 *   test as the host's Walnut server ==follower WS==> follower.hello {answersLocal: true}
 *   a real job run (the daemon's own `walnut plugin-job`): its run id is the caller
 *
 * The Mac falls silent past its quiet window and the companion takes the lead. The companion
 * leading is the leader away too: the job's call goes to this host's own Walnut server, as a
 * `gateway-request` naming the job in `caller`, exactly as while no one leads. Its refusal
 * (`needs_leader`, final or not) is the caller's answer: routeJob passes no fallback, so the call
 * is never relayed to the companion, which would run it without the job's identity.
 *
 * 2026-11-25: with the Mac away five hours and the companion leading, the daemon answered every
 * job call `hub_unreachable` "the Walnut that runs this job is not connected now" (309 times),
 * while session calls in the same window were handed to the follower and answered: the gate
 * before routeJob skipped the follower whenever the companion led.
 *
 * The rig is tests/helpers/follower-job-rig.ts. Hygiene: every dir is a temp dir (short: socket
 * paths); each daemon is stopped by the pid it wrote into its own dir, the fake host server and
 * the job run by the pids they logged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BINARY, BUN, JOB, QUIET_MS, WALNUT, cleanupFollowerTwins, cmd, companionLeads, companionLinked, rig, startCompanion, startGatewayCall, waitFor, writeJobChild, type Companion,
} from '../helpers/follower-job-rig.js'

/**
 * The daemon's log lines since `since` that say a call waited (for a leader, for this host's server
 * to see the leader away, for the Mac) or went to another leader: a call answered at once has none.
 */
function waitedOrRelayed(dir: string, since: number): string[] {
  return fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n)).sort()
    .flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n'))
    .flatMap((l) => { try { const j = JSON.parse(l) as { msg?: unknown; ts?: unknown }; return typeof j.msg === 'string' && Date.parse(String(j.ts ?? '')) >= since ? [j.msg] : [] } catch { return [] } })
    .filter((m) => /^gateway: /.test(m) && /wait|held|again|asked of the cloud companion|handed the call back/.test(m))
}

let base = ''
const started: number[] = []
let companion: Companion | null = null

beforeAll(async () => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'fgc-'))
  writeJobChild(base)
  companion = await startCompanion()
})

afterAll(async () => {
  await companion?.close()
  await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN && !BINARY)("standalone daemon: a plugin job's call while the cloud companion leads", () => {
  it('goes to this host\'s Walnut server naming the job, never "not connected"; the companion is asked nothing', async () => {
    // The takeover window is the quiet window: once the companion leads, the follower may write.
    const r = await rig({ base, started, name: 'cla', backup: true, takeoverMs: QUIET_MS })
    try {
      await companionLeads(r, companion!, 'cla-box')
      const view = await cmd(r.follower, { cmd: 'follower.status' })
      expect(view, JSON.stringify(view).slice(0, 300)).toMatchObject({ holder: 'backup', epoch: r.epoch + 1 })
      const { reply } = await startGatewayCall(r.d.sock, r.jobSid, 'task_create').done
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, result: { who: 'follower', op: 'task_create' } })
      expect(r.followerAsked).toHaveLength(1)
      // Named from the daemon's own record of the run, as while no one leads (unvouched: this
      // test process holds the run's id from outside the run).
      expect(r.followerAsked[0]).toMatchObject({ callerSid: 'external', caller: JOB })
      expect(r.followerAsked[0]!.caller).toEqual(JOB)
      expect(companion!.askedBy('cla-box')).toEqual([])
      expect(r.macAsked).toEqual([])
    } finally {
      r.awake(false)
      r.mac.close(); r.follower.close()
    }
  }, 120_000)

  it('the follower\'s needs_leader stands, final or not: the caller hears it, the companion is never asked', async () => {
    const refuse = (m: Record<string, any>) => {
      const op = String(m.payload?.name ?? '')
      return { errorCode: 'needs_leader', error: `${op} needs your Mac`, detail: op === 'task_create' ? { final: true } : {} }
    }
    const r = await rig({ base, started, name: 'clb', backup: true, takeoverMs: QUIET_MS, follower: refuse })
    try {
      await companionLeads(r, companion!, 'clb-box')
      const t0 = Date.now()
      for (const op of ['task_create', 'task_update']) {
        const { reply } = await startGatewayCall(r.d.sock, r.jobSid, op).done
        expect(reply, JSON.stringify(reply)).toMatchObject({ ok: false, error: { code: 'needs_leader', message: `${op} needs your Mac` } })
      }
      // At once: nothing waited for the Mac or for another leader to take it. A call that waited would
      // say so in the daemon's log before its answer, and be handed to the follower again.
      expect(waitedOrRelayed(r.d.dir, t0)).toEqual([])
      expect(r.followerAsked.map((m) => m.payload?.name)).toEqual(['task_create', 'task_update'])
      expect(r.followerAsked.every((m) => m.callerSid === 'external' && JSON.stringify(m.caller) === JSON.stringify(JOB))).toBe(true)
      // No gateway-request reached the companion's bridge for either call.
      expect(companion!.askedBy('clb-box').map((m) => m.payload?.name)).toEqual([])
      expect(r.macAsked).toEqual([])
    } finally {
      r.awake(false)
      r.mac.close(); r.follower.close()
    }
  }, 120_000)

  it('a call at the Mac when that goes silent ends as a session\'s does: a write may have run there, a read is this host\'s server\'s', async () => {
    const r = await rig({ base, started, name: 'cls', backup: true, primary: () => null })
    try {
      const bridge = await companionLinked(r, companion!, 'newdev')
      expect((await cmd(r.mac, { cmd: 'hello', run: 'run-cls', readOps: ['task_get'] })).ok).toBe(true)
      expect((await cmd(bridge, { cmd: 'leader.witness', walnutId: WALNUT, ownServer: false, boundedWaits: true })).ok).toBe(true)
      const [write, read] = [startGatewayCall(r.d.sock, r.jobSid, 'task_create'), startGatewayCall(r.d.sock, r.jobSid, 'task_get')]
      await waitFor(() => r.macAsked.length === 2, 10_000, 'both calls at the Mac')
      r.awake(false)
      const [wrote, got] = await Promise.all([write.done, read.done])
      // Its own words: the whole time of a call without the rule ends in "primary server timed out".
      expect(wrote.reply, JSON.stringify(wrote)).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringMatching(/went silent before it answered.*may have run/) } })
      expect(got.reply, JSON.stringify(got)).toMatchObject({ ok: true, result: { who: 'follower', op: 'task_get' } })
      expect(r.followerAsked).toMatchObject([{ caller: JOB, payload: { name: 'task_get' } }])
      expect(companion!.askedBy('newdev')).toEqual([])
    } finally {
      r.awake(false)
      r.mac.close(); r.follower.close()
    }
  }, 120_000)
})
