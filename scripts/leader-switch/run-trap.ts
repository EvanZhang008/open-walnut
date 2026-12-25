/**
 * The rehearsal's side of run-trap.cjs: the environment that loads it in every process of machine B, and the verdict on what it wrote.
 * A Mac's sandbox refuses the same things (mac-sandbox.ts), so each line here is a denial on a real Mac: S0 on the fake Mac fails first.
 */
import path from 'node:path'
import { DENIED_PROGRAMS, denyFolders } from './mac-sandbox.js'

/** The production's exit trace, a link into the denied state folder on an upgraded Mac (run 3c7e5e: read through it at a start). */
const EXIT_TRACE = '/tmp/open-walnut-exit.log'

export const trapFile = (R: string): string => `${R}/run/attempts.jsonl`
/** `home`: the account's own home (never the run's HOME). */
export function trapEnv(R: string, home: string): Record<string, string> {
  const folders = [...denyFolders(home).map((d) => d.replace(/^\/private\/tmp(?=\/|$)/, '/tmp')), EXIT_TRACE]
  return {
    BUN_OPTIONS: `--preload=${R}/code/scripts/leader-switch/run-trap.cjs`,
    WALNUT_REHEARSAL_TRAP: trapFile(R),
    WALNUT_REHEARSAL_TRAP_RULES: JSON.stringify({ folders, programs: DENIED_PROGRAMS.map((p) => path.basename(p)) }),
  }
}

export interface Attempt { at: string; pid: number; op: string; target: string; argv: string[]; stack: string[] }
/** The first line of the stack that is Walnut's own code. */
const origin = (a: Attempt): string => (a.stack.find((l) => /\/(?:src|packages|plugin-store|dist)\//.test(l) && !l.includes('node_modules')) ?? a.stack[0] ?? '?').replace(/^at /, '').replace(/\(?\S*?\/((?:src|packages|plugin-store|dist)\/[^)]*)\)?/, '$1')
/** `text` null: no file, so nothing was watched (the trap writes one line when B's agent starts: `op` start). */
export function trapVerdict(text: string | null): { ok: boolean; detail: string } {
  const all = (text ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Attempt)
  const starts = all.filter((a) => a.op === 'start').length
  // The rehearsal's own check of this computer's other addresses dials them on purpose (isolation.ts).
  // A child without the trap is a program nothing watched (run 3c7e5e: the host server's environment, made afresh), ps apart: it is the run's own.
  const tries = all.filter((a) => a.op !== 'start' && a.op !== 'thread' && !(a.op === 'unwatched' && /\/psbin\/(ps|lsof) /.test(`${a.target} `)) && !a.stack.some((l) => l.includes('/scripts/leader-switch/isolation.ts')))
  if (!starts) return { ok: false, detail: 'the trap ran in no process, so nothing was watched' }
  const by = new Map<string, number>()
  for (const a of tries) { const k = `${a.op} ${a.target} by ${origin(a)}`; by.set(k, (by.get(k) ?? 0) + 1) }
  return { ok: !tries.length, detail: `${starts} process(es) watched, ${tries.length} tries${by.size ? `: ${[...by].map(([k, n]) => `${n} x ${k}`).join('; ')}` : ''}` }
}
