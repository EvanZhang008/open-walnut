/**
 * The readiness check's parts in a leader server (readiness.ts): this server's permission and its read of the
 * witnesses, the switch's own checks (switch-checks.ts), and the way back, which is this machine's reach of the
 * witnesses as a candidate (witness-reach.ts: its own witness, direct doors and relays, never a leader link).
 */
import { WALNUT_HOME } from '../../../constants.js'
import { withDeadline } from '../../../lib/with-deadline.js'
import { getVersion } from '../../version.js'
import { majorityOf } from '../permit/types.js'
import { currentLeaderPermit } from './boot.js'
import { readHomeSwitchConfig } from './settings.js'
import { olderVersion } from './self-check.js'
import { newSwitchId } from './ticket.js'
import { lockHolder, switchLockFile } from './records.js'
import { gatedVersion, readSwitchState, type SourceStep } from './flow.js'
import type { ReadinessDeps, WayBackReach } from './readiness.js'

/**
 * The whole readiness check: the candidate's own check (150 s, CHECK_DEADLINE_MS in switch-checks.ts), the catch-up,
 * which can take up to the commit window, and a minute for the begin's checks and the witness reads.
 */
export function readinessDeadlineMs(commitWindowMs: number): number {
  return 150_000 + commitWindowMs + 60_000
}
/** The witness read waits its turn behind the permission's own work (runtime.ts serial): never longer than this. */
const WITNESS_READ_DEADLINE_MS = 15_000
/** A switch record on this home at one of these steps is a switch under way (preflight, done and rolled back are not). */
const UNDER_WAY: ReadonlySet<SourceStep> = new Set(['handover', 'stop-source', 'wait-target', 'hand-off', 'cancel', 'restore', 'start-source'])

/** A switch running from this home now, in words, else null: the job's lock held by a live process, or its record mid-way. */
export function switchUnderWayAt(home: string): string | null {
  const pid = lockHolder(switchLockFile(home))
  if (pid) return `a leader switch runs from this home now (process ${pid}); check again once it ends`
  const st = readSwitchState(home)
  if (st && UNDER_WAY.has(st.step as SourceStep)) return `switch ${st.id} is at its ${st.step} step on this home; check again once it ends (\`walnut leader switch --status\`)`
  return null
}

export function productionReadinessDeps(): ReadinessDeps {
  const settings = () => readHomeSwitchConfig(WALNUT_HOME).settings
  const held = () => { const p = currentLeaderPermit(); return p && !p.trial ? p : null }
  return {
    permit: () => {
      const p = held()
      if (!p) return null
      const s = p.runtime.status()
      return { machine: p.machine, state: s.state, mayAct: s.mayAct }
    },
    readWitnesses: async () => {
      const p = held()
      const s = settings()
      if (!p || !s) throw new Error('this server does not run the write permission')
      const r = await withDeadline(p.runtime.readWitnesses(), WITNESS_READ_DEADLINE_MS, () => { throw new Error(`the witnesses did not answer within ${WITNESS_READ_DEADLINE_MS / 1000} s`) })
      const need = majorityOf(s.witnesses.map((w) => w.id))
      const naming = r.leading ? r.answered - (r.behind?.length ?? 0) : 0
      return { answered: r.answered, of: r.of, need, naming, standingHolder: r.standing?.holder ?? null }
    },
    begin: async (to, switchId) => (await import('./switch-checks.js')).beginChecks({ to, me: held()?.machine ?? '', switchId }),
    candidate: async (to, switchId) => (await import('./switch-checks.js')).candidateCheck({ to, me: held()?.machine ?? '', switchId }),
    catchUp: async (switchId) => (await import('./switch-checks.js')).standbyCatchUp(switchId),
    wayBack: () => wayBackReach(),
    commitWindowMs: () => settings()?.commitWindowMs ?? 300_000,
    version: () => gatedVersion(process.env, 'WALNUT_LEADER_SWITCH_FAKE_VERSION') || getVersion(),
    newSwitchId: () => newSwitchId(),
    olderVersion: (a, b) => !!a && !!b && olderVersion(a, b),
    switchUnderWay: () => switchUnderWayAt(WALNUT_HOME),
    deadlineMs: () => readinessDeadlineMs(settings()?.commitWindowMs ?? 300_000),
    now: () => Date.now(),
    // For a stopped switch's resume from the standby, which this server's memory does not reach (check-verdict.ts).
    finished: (st) => {
      void Promise.all([import('../../device-store.js'), import('./check-verdict.js')]).then(async ([{ instanceIdAt }, { writeCheckVerdict }]) => {
        const walnutId = await instanceIdAt(WALNUT_HOME)
        if (walnutId) writeCheckVerdict(WALNUT_HOME, walnutId, st)
      }).catch(() => { /* the window's own gate stands; the standby then gives the command */ })
    },
  }
}

/**
 * Could this machine lead again after the switch: the witnesses it reaches as a candidate would (no leader link, no
 * host link: that one closes at the other leader's stop), and whether that majority needs a relay, which a switch
 * takes only with leader_switch.relay_commit.
 */
export async function wayBackReach(): Promise<WayBackReach> {
  const [{ probeWitnessReach, commitReach, relayNeed }, { thisMachine }, { thisWalnutId }] = await Promise.all([
    import('./witness-reach.js'), import('./permit-ops.js'), import('./witness-transport.js'),
  ])
  const s = readHomeSwitchConfig(WALNUT_HOME).settings
  if (!s) throw new Error('config.yaml has no leader_switch section')
  const walnutId = await thisWalnutId()
  const r = await probeWitnessReach({ places: s.witnesses, params: s.params, here: thisMachine(process.env, walnutId), walnutId })
  const need = majorityOf(s.witnesses.map((w) => w.id))
  const rn = relayNeed(r, need)
  return { answered: r.answered, alone: commitReach(r), need, of: s.witnesses.length, relayNeeded: rn.needsRelay, relayCommit: s.relayCommit }
}
