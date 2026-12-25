/**
 * The fake Mac's stand-in of the Mac's sandbox (rehearsal (b) with B on this Linux computer, `--real-dial-fake`). On a real Mac
 * the agent and everything it starts run under `sandbox-exec -f <root>/run/rehearsal.sb`, where macOS refuses every exec of a
 * program that is setuid or setgid (the kernel logs `Sandbox: <name>(<pid>) deny(1) forbidden-exec-sugid`; run 312589 logged five
 * of the run's own, from `/bin/ps`). The fake runs the same agent under real/fake-mac/sandbox.sh, where those programs cannot run
 * either, and judges the same way afterwards: real/mac/run-pids.sh (C0) before the cleanup, real/mac/sandbox-denials.sh (C2) after it
 * over the stand-in of the Mac's `log show`, mac-evidence.ts judgeSandboxDenials on its output.
 *
 * Steps, as the Mac's: S4b is the ps broker (fakeMacPsBroker), S5 is real/fake-mac/prepare.sh (the stubs, the stand-in log, its self test), S7 runs the agent through
 * `fakeSandboxed`, C0 and C2 are `fakeSandboxDenials`.
 *
 * Fidelity, what the stand-in does not do as the Mac does:
 *  - the Mac refuses by the file's setuid or setgid bit; the stand-in by the path (the programs macOS has setuid or setgid, where
 *    this computer has one of the same name). A program setuid on macOS that this computer lacks is not covered.
 *  - on the Mac the exec fails (EPERM) and no process starts; here the stub runs, logs, and exits 126 with no output. A caller that
 *    reads only stdout and ignores errors sees the same empty answer on both.
 *  - the rest of the profile (the account's data folders, the production's ports, the denied programs) is not stood in for, and the
 *    stand-in log holds only the stubs' lines (the Mac's holds every app's).
 *  - the process provider: the agent is told to use the macOS one (ps and lsof, `WALNUT_REHEARSAL_PROC=darwin`), but B's daemon and
 *    server run their Linux branches (/proc), so a darwin-only exec of theirs is not reached here.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Transport } from './transport.js'
import { judgeSandboxDenials } from './mac-evidence.js'
import { psBrokerCommand } from './mac-ps-broker.js'

const FAKE_MAC = path.join(import.meta.dirname, 'real', 'fake-mac')
const MAC = path.join(import.meta.dirname, 'real', 'mac')
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The stand-in's own folder: beside the root (the cleanup removes the root; C2 reads the log after it). */
export const fakeKernelDir = (R: string): string => path.join(path.dirname(R), 'fake-kernel')

/** prepare.sh's self test (`selftest: PASS <name>`): each one must pass before the agent starts. */
export const FAKE_SELFTEST_CHECKS = ['the stand-in runs the program as this account', '/bin/ps is denied under the sandbox', 'the stand-in log holds the decoy program\'s denial', 'the root\'s ps lists this account\'s processes under the sandbox', 'control: a file outside the root can be written outside the sandbox', 'a file outside the root cannot be written', 'a file in the root can be written', 'the processes in a folder are listed under the sandbox, with their command lines'] as const

export function judgeFakeSelfTest(out: string): { ok: boolean; missing: string[]; failed: string[] } {
  const pass = new Set<string>()
  const failed: string[] = []
  for (const l of out.split('\n')) {
    const m = /^selftest: (PASS|FAIL) (.+?)\s*$/.exec(l)
    if (m) (m[1] === 'PASS' ? pass.add(m[2]!) : failed.push(m[2]!))
  }
  const missing = FAKE_SELFTEST_CHECKS.filter((c) => !pass.has(c))
  return { ok: !failed.length && !missing.length, missing, failed }
}

/**
 * S4b, as the Mac's: the ps broker (real/mac/ps-broker.ts) started through the operator's transport, outside the stand-in, before S5
 * (whose prepare.sh writes <root>/psbin/ps as its client and stops without it). Resolves once it listens; `stop` ends it (SIGTERM, as
 * C1's host_exec_stop) and keeps what it printed as ps-broker.txt. The cleanup ends it too (its cwd is the root's run folder).
 */
export async function fakeMacPsBroker(inner: Transport, R: string, evidence: (name: string, text: string) => void): Promise<{ stop: () => void }> {
  // The sheet's own command (mac-ps-broker.ts psBrokerCommand): make-root.sh made the run, tmp and machine folders, as the Mac's S2 does.
  const child = inner.spawn(psBrokerCommand(R))
  let out = ''
  child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8') })
  child.stderr.on('data', (d: Buffer) => { out += d.toString('utf8') })
  child.stdin.end()
  let stopped = false
  const stop = () => { if (!stopped) { stopped = true; try { child.kill('SIGTERM') } catch { /* gone */ } } evidence('ps-broker.txt', out || '(nothing printed)\n') }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error(`the fake Mac's ps broker did not listen within 60 s: ${out.trim().slice(0, 300)}`)) }, 60_000)
    const look = () => { if (/^ps-broker: listening on /m.test(out)) { clearTimeout(timer); child.stdout.off('data', look); resolve() } }
    child.stdout.on('data', look)
    child.once('exit', (c) => { clearTimeout(timer); evidence('ps-broker.txt', out || '(nothing printed)\n'); reject(new Error(`the fake Mac's ps broker exited ${c} before it listened: ${out.trim().slice(0, 300)}`)) })
  })
  return { stop }
}

/** S5: the stand-in made and proved (through the operator's transport: the driver writes nothing of B's itself). Throws when it does not hold. */
export async function fakeMacPrepare(inner: Transport, R: string, evidence: (name: string, text: string) => void): Promise<void> {
  const r = await inner.sh(`sh ${shq(path.join(FAKE_MAC, 'prepare.sh'))} ${shq(R)} ${shq(fakeKernelDir(R))}`, { timeoutMs: 120_000 })
  evidence('selftest.txt', `${r.out}${r.err ? `\n[stderr] ${r.err}` : ''}\n[exit ${r.code}]\n`)
  const j = judgeFakeSelfTest(r.out)
  const said = r.out.split('\n').find((l) => l.startsWith('prepare: FAIL'))
  if (said) throw new Error(`the fake Mac's sandbox stand-in did not hold (selftest.txt): ${said.slice('prepare: FAIL '.length)}`)
  if (r.code !== 0 || !j.ok) throw new Error(`the fake Mac's sandbox stand-in did not hold (selftest.txt): failed ${j.failed.join(', ') || '-'}; missing ${j.missing.join(', ') || '-'}${r.err ? `; ${r.err.trim().slice(0, 300)}` : ''}`)
}

/** S7's command under the stand-in: the agent and everything it starts. */
export const fakeSandboxed = (R: string, script: string): string => `exec sh ${shq(path.join(FAKE_MAC, 'sandbox.sh'))} ${shq(fakeKernelDir(R))} /bin/sh -c ${shq(script)}`

/** C0, before the cleanup removes the root: the run's pids (real/mac/run-pids.sh, as on the Mac). */
export async function fakeMacRunPids(inner: Transport, R: string): Promise<string> {
  const r = await inner.sh(`sh ${shq(path.join(MAC, 'run-pids.sh'))} ${shq(R)} ${shq(path.join(fakeKernelDir(R), 'pids'))}`, { timeoutMs: 60_000 })
  return `${r.out}${r.err ? `[stderr] ${r.err}` : ''}[exit ${r.code}]\n`
}

/** C2, after the cleanup: real/mac/sandbox-denials.sh over the stand-in log, and the Mac's judgement of it. */
export async function fakeMacDenials(inner: Transport, R: string, evidence: (name: string, text: string) => void): Promise<{ name: string; ok: boolean; detail: string }> {
  const K = fakeKernelDir(R)
  const name = 'real-fake: the sandbox stand-in denied nothing to the run\'s own processes (real/mac/run-pids.sh and sandbox-denials.sh, as on the Mac)'
  if (!fs.existsSync(path.join(K, 'pids'))) return { name, ok: false, detail: 'no pid list (C0 did not run)' }
  // The decoy port is the Mac's self test's; the stand-in has none (1: no line names it).
  const r = await inner.sh(`PATH=${shq(path.join(K, 'bin'))}:"$PATH" sh ${shq(path.join(MAC, 'sandbox-denials.sh'))} ${shq(path.join(K, 'marker'))} ${shq(path.join(K, 'pids'))} ${shq(R)} 1`, { timeoutMs: 60_000 })
  evidence('sandbox-denials.txt', r.out)
  const detail = (() => { try { return fs.readFileSync(path.join(K, 'sugid-detail.log'), 'utf8') } catch { return '' } })()
  evidence('sugid-detail.txt', detail || '(none)\n')
  const j = judgeSandboxDenials(r.out)
  return { name, ok: r.code === 0 && j.ok, detail: `${j.detail}${detail ? `; refused: ${[...new Set(detail.split('\n').filter(Boolean).map((l) => /exec (\S+)/.exec(l)?.[1] ?? '?'))].join(', ')}` : ''}` }
}
