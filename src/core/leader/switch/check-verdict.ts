/**
 * The last readiness check's verdict, kept beside this machine's instance lock (machine-id.ts checkVerdictFile), never
 * in the home: the one fact a stopped switch's resume needs from the server that ran the check. That server stops for
 * the switch, and the standby the launcher starts in its place (handed-over.ts) is a new process, while a resume
 * before the commit is the same one-way move as the start (window-switch.ts resumeRefusal): it goes on from a window
 * only where the check that let the switch start found the way back.
 *
 * Written once per finished check by the server (readiness-deps.ts), read by the standby (standby-switch.ts). It names
 * the Walnut it is of (two Walnuts on one machine never read each other's), the host row and machine checked, the
 * verdict and when it finished. A switch's gate counts it only when it is that switch's target and finished within
 * START_CHECK_FRESH_MS before the switch started: the check its start went on (a later one cannot run while a switch
 * is mid-way; an earlier one is another switch's).
 */
import fs from 'node:fs'
import { writeDurableJson } from '../../../lib/durable-json.js'
import { checkVerdictFile } from './machine-id.js'
import type { ReadinessCheckState } from './readiness.js'
import { START_CHECK_FRESH_MS } from './switch-facts.js'

export interface CheckVerdict {
  v: 1
  walnutId: string
  host: string
  machine: string
  verdict: 'ready' | 'one-way' | 'refused'
  finishedAt: number
}

/** Keep a finished check's verdict for `home` (its Walnut id `walnutId`). Unfinished checks are not kept. */
export function writeCheckVerdict(home: string, walnutId: string, st: ReadinessCheckState, env: NodeJS.ProcessEnv = process.env): void {
  if (!st.finishedAt || !st.verdict) return
  const v: CheckVerdict = { v: 1, walnutId, host: st.host, machine: st.machine, verdict: st.verdict, finishedAt: st.finishedAt }
  writeDurableJson(checkVerdictFile(home, env), v)
}

/** The kept verdict for `home`, or null (none, unreadable, or of another shape). Read only. */
export async function readCheckVerdict(home: string, env: NodeJS.ProcessEnv = process.env): Promise<CheckVerdict | null> {
  try {
    const v = JSON.parse(await fs.promises.readFile(checkVerdictFile(home, env), 'utf8')) as Partial<CheckVerdict>
    return v?.v === 1 && typeof v.walnutId === 'string' && typeof v.host === 'string' && typeof v.machine === 'string'
      && (v.verdict === 'ready' || v.verdict === 'one-way' || v.verdict === 'refused') && typeof v.finishedAt === 'number'
      ? v as CheckVerdict : null
  } catch { return null }
}

/**
 * Why the kept verdict opens no resume of the switch `sw` before its commit, or null: it is this Walnut's (`walnutId`),
 * of the switch's target, finished within START_CHECK_FRESH_MS before the switch started, and found the way back.
 */
export function verdictRefusal(o: { verdict: CheckVerdict | null; walnutId: string | null; sw: { to: string; startedAt: string } }): { code: string; why: string } | null {
  const v = o.verdict
  const started = Date.parse(o.sw.startedAt)
  if (!v || !o.walnutId || v.walnutId !== o.walnutId || v.machine !== o.sw.to || !Number.isFinite(started)
    || v.finishedAt > started || started - v.finishedAt > START_CHECK_FRESH_MS) {
    return { code: 'unchecked', why: 'this computer keeps no readiness check of that switch that found the way back' }
  }
  if (v.verdict !== 'ready') return { code: 'not_ready', why: v.verdict === 'one-way' ? 'your main Walnut could not move back here after this switch' : 'the readiness check before it refused' }
  return null
}
