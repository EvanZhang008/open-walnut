/**
 * The production watch and the dialog watch of a Mac run, ON the Mac (the agent's operations watchStart, watchSample, dialogWatch).
 * The agent holds the "before" itself: the GO gate's output the operator staged into the root ($ROOT/run/gate.txt, MAC_GATE_IN_ROOT),
 * checked against the sha256 clouddev judged (its gate facts), or, in the fake Mac, its own first snapshot. Each sample is judged
 * there with the same functions the driver used (mac-judge.ts productionVerdict, newDialogs), and only whitelisted fields go back:
 *
 *   per production process   pid, start (its start second), version (of its program's versions/<v>/ folder, or null),
 *                            listening (it holds a TCP listener; null when that could not be read), changed (new since the last answer)
 *   the verdict              same | void | abort
 *   per new dialog program   pid and a fixed kind (dialog | sound)
 *
 * Never a command line, a path, a title or a task id. The full snapshots stay on the Mac in the root (procs-during.txt,
 * procs-changed.txt, dialogs.txt under run/), where the operator's C0 copies them for the Mac's own evidence judge.
 * tests/scripts/mac-judge-on-mac.test.ts holds the whitelist (WATCH_ANSWER_KEYS, WATCH_PROC_KEYS, DIALOG_KEYS).
 */
import { createHash } from 'node:crypto'
import { classifyProcs, LOG_ONLY, parseSnapshot } from './production-watch.js'
import { dialogShaped, gateJobPids, heldByRunFreeze, newDialogs, parseGate, productionPids, productionVerdict, runnerDeploying, runOfRoot, sessionPids, snapshotFromRows, withoutTurns, type DeployShape, type DialogProc } from './mac-judge.js'
import type { ProcRow } from './mac-proc.js'

/** Where the operator stages the GO gate's output in the root (S2 copies it there; the agent reads it as its "before"). */
export const MAC_GATE_IN_ROOT = 'run/gate.txt'
/** The keys of a watch answer, and of one production process in it, and of one new dialog program. */
export const WATCH_ANSWER_KEYS = ['kind', 'procs'] as const
export const WATCH_PROC_KEYS = ['pid', 'start', 'version', 'listening', 'changed'] as const
export const DIALOG_KEYS = ['pid', 'kind'] as const

export interface WatchProc { pid: number; start: number; version: string | null; listening: boolean | null; changed: boolean }
export interface WatchAnswer { kind: 'same' | 'void' | 'abort'; procs: WatchProc[] }
export interface DialogAnswer { pid: number; kind: 'dialog' | 'sound' }

export interface WatchStartArgs {
  /** The real Mac: the gate in the root is required, and must hash to this (the facts clouddev judged). Absent: the fake Mac (no gate). */
  gateSha256?: string
  deploy?: DeployShape | null
  /** The plan's task id (the run's own host_exec jobs are other work: productionVerdict's runTask). */
  task?: string
  /** Folders whose processes are not the machine's production (the fake Mac: this computer's repo and work dir). */
  also?: string[]
}

/** What the Mac gives the watch: a snapshot now (snapshotFromRows' format), the dialog programs now, and which pids listen. */
export interface WatchMachine {
  root: string
  uid: number
  snapshot: (also: string[]) => string
  rows: () => ProcRow[]
  listening: (pids: number[]) => Set<number> | null
  /** The GO gate's output in the root, or null when there is none. */
  gate: () => string | null
  /** Append to (or write) a file of the root's run/ folder: the full lines stay on the Mac. */
  keep: (name: 'procs-during.txt' | 'procs-changed.txt' | 'dialogs.txt' | 'procs-before.txt', text: string, append: boolean) => void
}

interface WatchState {
  before: string
  later: string[]
  deploy: DeployShape | null
  ctx: { home: string; uid: string }
  held: boolean
  production?: Set<number>
  task?: string
  also: string[]
  dialogBase: DialogProc[]
  /** The production processes (`pid start`) of the last answer; null before the first. */
  lastKeys: Set<string> | null
}

/** A program's version: the `versions/<v>/` folder it runs from (the daemon's), plain letters only; else null. */
export const versionOf = (program: string): string | null => /\/versions\/([A-Za-z0-9._+-]{1,40})\//.exec(program)?.[1] ?? null

/** The production processes of one snapshot (every one a change of which is not logged only), whitelisted. */
function productionProcs(snap: string, s: Pick<WatchState, 'production' | 'task' | 'lastKeys'>, listening: (pids: number[]) => Set<number> | null): WatchProc[] {
  const procs = parseSnapshot(withoutTurns(snap))
  const c = classifyProcs(procs, { mac: true, sessions: sessionPids(snap), ...(s.production ? { production: s.production } : {}), ...(s.task ? { runTask: s.task } : {}) })
  const prod = procs.filter((p) => !LOG_ONLY.has(c.get(p.pid)!))
  let on: Set<number> | null = null
  try { on = listening(prod.map((p) => p.pid)) } catch { on = null }
  return prod.map((p) => ({ pid: p.pid, start: Number(p.tick), version: versionOf(p.program), listening: on ? on.has(p.pid) : null, changed: s.lastKeys !== null && !s.lastKeys.has(`${p.pid} ${p.tick}`) }))
}

const kindOfDialog = (d: DialogProc): DialogAnswer['kind'] => (/(^|\/)(say|afplay)( |$)/.test(d.what) ? 'sound' : 'dialog')

/** The agent's watch, over one machine (the agent passes the Mac's own; the tests a synthetic one). */
export function macWatch(m: WatchMachine) {
  let s: WatchState | null = null
  const answer = (kind: WatchAnswer['kind'], snap: string): WatchAnswer => {
    const procs = productionProcs(snap, s!, m.listening)
    s!.lastKeys = new Set(procs.map((p) => `${p.pid} ${p.start}`))
    return { kind, procs }
  }
  return {
    /** The "before": the GO gate in the root (the real Mac) or a snapshot now (the fake Mac), and the dialog programs' baseline. */
    watchStart: (o: WatchStartArgs = {}): WatchAnswer => {
      const raw = m.gate()
      if (o.gateSha256 !== undefined) {
        if (raw === null) throw new Error(`watchStart: no gate in the root (${MAC_GATE_IN_ROOT}): S2 copies the GO gate's output there`)
        const sha = createHash('sha256').update(raw).digest('hex')
        if (sha !== o.gateSha256) throw new Error(`watchStart: the gate in the root (${MAC_GATE_IN_ROOT}) is not the one clouddev judged (its sha256 differs): copy the GO gate of S1r there`)
      }
      const gate = o.gateSha256 !== undefined && raw !== null ? parseGate(raw) : null
      const also = o.also ?? []
      const before = gate ? snapshotFromRows(gate.rows, { uid: gate.uid, selfPid: -1, paths: gate.paths, ownPids: gateJobPids(gate) }) : m.snapshot(also)
      s = {
        before, later: [], deploy: o.deploy ?? null, also, lastKeys: null,
        ctx: { home: gate?.home ?? '', uid: String(gate ? gate.uid : m.uid) },
        held: gate !== null && !runnerDeploying(gate.runner) && heldByRunFreeze(gate.runner, runOfRoot(gate.root)),
        ...(gate ? { production: productionPids(gate) } : {}), ...(o.task ? { task: o.task } : {}),
        dialogBase: [...(gate ? dialogShaped(gate.rows) : []), ...dialogShaped(m.rows())],
      }
      m.keep('procs-before.txt', before, false)
      return answer('same', before)
    },
    /** One sample now, judged against the before and every sample so far (productionVerdict, as the driver did). */
    watchSample: (): WatchAnswer => {
      if (!s) throw new Error('watchSample: no watchStart yet')
      const now = m.snapshot(s.also)
      s.later.push(now)
      const v = productionVerdict(s.before, s.later, s.deploy, s.ctx, false, s.held ? { before: true, later: s.later.map(() => true) } : {}, s.production, s.task)
      if (v.lines.length) m.keep('procs-during.txt', `${new Date().toISOString()}\n${v.lines.join('\n')}\n`, true)
      if (v.kind !== 'same') m.keep('procs-changed.txt', now, false)
      return answer(v.kind, now)
    },
    /** The dialog or sound programs that were not there at the start: pid and kind only. */
    dialogWatch: (): DialogAnswer[] => {
      if (!s) throw new Error('dialogWatch: no watchStart yet')
      const fresh = newDialogs(s.dialogBase, dialogShaped(m.rows()))
      if (fresh.length) m.keep('dialogs.txt', `${new Date().toISOString()} ${fresh.map((d) => `pid ${d.pid}: ${d.what}`).join(' | ')}\n`, true)
      return fresh.map((d) => ({ pid: d.pid, kind: kindOfDialog(d) }))
    },
  }
}

/** One watch answer as an evidence line each (procs-before.txt, procs-during.txt, procs-changed.txt on clouddev): whitelisted fields only. */
export const watchLines = (a: WatchAnswer): string => `verdict ${a.kind}\n${a.procs.map((p) => `pid ${p.pid} start ${p.start} version ${p.version ?? '-'} listening ${p.listening === null ? '?' : p.listening ? 'yes' : 'no'} changed ${p.changed ? 'yes' : 'no'}`).join('\n')}${a.procs.length ? '\n' : ''}`
