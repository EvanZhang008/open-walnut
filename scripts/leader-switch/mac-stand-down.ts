/**
 * The experiment turned off on the Mac-shaped leader (docs/reference/leader-switch.md, "Turning it off"): the world of
 * rehearseMacShaped with the takeover on, switched to B (the Mac: it keeps no witness), then the stand-down's
 * leader-cut way (stand-down-rehearsal.ts) with B as the leader and A as its standby. B's witnesses are w-k (its door)
 * and w-h through the companion's relay (H's service); w-a it reaches only through the host service the handover left on A. Right before the cut, H's service runs
 * with the experiment off (host-services.ts offFile, as the leader's Settings write reaching a host's config copy would
 * leave it): from then w-h takes proposals only from its record's machine and still answers reads ("A witness while the
 * experiment is off"), so B leads and stands down on w-h and w-k, and A's watch reads that stand-down on w-h (through
 * the relay) and w-k. Then B is started again with the experiment off.
 */
import path from 'node:path'
import { status, waitFor, type Checks } from './rehearsal.js'
import { hostServiceOffFile, type RemoteWorld } from './remote-world.js'
import { readPermitParams, recordAt, type MacShapedVariant } from './remote-rehearsal.js'
import { TAKEOVER_ON, cutFile } from './takeover-rehearsal.js'
import { standDown, type StandDownStage } from './stand-down-rehearsal.js'

/** The world's folder and ports (beside the other worlds' offsets), the takeover on, and each machine's cut file. */
export const MAC_STAND_DOWN_WORLD: Omit<MacShapedVariant, 'then'> = {
  dir: 'mac-sd',
  portOffset: 70,
  world: { takeover: { ...TAKEOVER_ON }, machineEnv: (m) => ({ WALNUT_LEADER_SWITCH_CUT_FILE: cutFile(m) }) },
  prefix: 'mac stand-down (the switch first)',
}

export async function macStandDownAfterSwitch(x: { c: Checks; w: RemoteWorld; times: Record<string, string>; log: (s: string) => void }, walnutId: string): Promise<void> {
  const { c, w } = x
  const label = 'stand-down (mac, leader-cut)'
  const pid = await w.side(w.b).runningPid()
  const validMs = (await readPermitParams(w.b)).validMs
  if (!c.add(`${label}: the Mac-shaped B leads after the switch, the takeover on, its server's pid known`, !!pid, `pid ${pid}`)) return
  const stage: StandDownStage = {
    a: w.b, b: w.a, api: (...a) => w.api(...a), io: (m) => w.io(m), validMs, byHand: (m, l, t) => w.byHand(m, l, t),
    witnessRecords: async () => Promise.all(w.witnessIds.map(async (id) => {
      const h = await recordAt(w.witnessRoot[id]!, walnutId, id)
      return h ? { witness: id, number: h.number, kind: h.kind, holder: h.holder, ...(h.by ? { by: h.by } : {}), ...(h.progress?.by ? { stampedBy: h.progress.by } : {}) } : null
    })),
    hostsOff: async ({ label: l, watchText, restartWatch }) => {
      const line = async () => (await watchText()).trim().split('\n').slice(-1)[0] ?? ''
      const readsB = async () => new RegExp(`machine ${w.b.id} still holds the write permission`).test(await line())
      // H's service on: A's watch reads B's record at a majority (w-h through the companion's relay, and w-k).
      const reads = await waitFor('A\'s watch to read B\'s record', readsB, 60_000, 1_000).then(() => true, () => false)
      c.add(`${l}: while H's service has the experiment on, A's watch reads B's record at a majority (w-h through the companion's relay)`, reads, await line())
      await w.io(w.h).op('write', hostServiceOffFile(w.h.dir), `off at ${new Date().toISOString()}\n`)
      x.log(`${l}: H's service to the experiment off`)
      // B's server (it leads) configures H's service again with the experiment off (host-services.ts), its own log says.
      const serverLog = path.join(w.b.home, 'local', 'leader-switch', 'server-leader.log')
      const said = /REHEARSAL_HOST_SERVICE .*"ok":true,"experiment":"off"/
      const off = await waitFor('H\'s service to run with the experiment off', async () => said.test((await w.io(w.b).op('text', serverLog)) ?? ''), 60_000, 1_000).then(() => true, () => false)
      c.add(`${l}: B's server configured H's service with the experiment off`, off, ((await w.io(w.b).op('text', serverLog)) ?? '').split('\n').filter((s) => /REHEARSAL_HOST_SERVICE/.test(s)).slice(-2).join(' | '))
      // Off there, w-h still answers reads, and proposals only from its record's machine ("A witness while the experiment
      // is off"). A watch started now (its log prints a line only when its status changes) reads B's record once H's
      // service, started again on the new word, parked again.
      await restartWatch()
      const again = await waitFor('a new watch on A to read B\'s record', readsB, 420_000, 2_000).then(() => true, () => false)
      c.add(`${l}: with the experiment off in H's service, a watch started then on A reads B's record (w-h answers reads with it off)`, again, (await watchText()).trim().split('\n').slice(-2).join(' | '))
      // Two renew rounds: B keeps leading on w-h (taking its record's machine's renewals with the experiment off) and w-k.
      await new Promise((r) => setTimeout(r, 2 * 15_000 + 3_000))
      const st = await status(w, w.b)
      const held = await stage.witnessRecords!()
      const wh = held.find((h) => h?.witness === 'w-h')
      c.add(`${l}: B still leads on w-h and w-k, w-h's service taking its renewals with the experiment off`, st?.mayAct === true && wh?.holder === w.b.id && wh.kind === 'renew', `${JSON.stringify(st)}; ${JSON.stringify(held)}`)
    },
  }
  await standDown(c, stage, 'leader-cut', pid!, x.times, x.log, 'mac, leader-cut')
}
