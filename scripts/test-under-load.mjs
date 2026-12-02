#!/usr/bin/env node
// Runs a command while every CPU is busy, to prove a test holds on a loaded machine.
//
//   node scripts/test-under-load.mjs [--procs N] [--runs K] -- <command> [args...]
//
// It starts N spinning processes at the same priority as the command (default: one per
// CPU this process may use, cgroup quota included), runs the command K times (default 1),
// stops the spinners, and exits with the first failing run's code (0 when every run passed).
// A test that holds elapsed wall clock under a fixed number fails here; a test that proves
// its point another way passes (tests/core/wall-clock-bound-ratchet.test.ts).
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { readFileSync } from 'node:fs'

function cpuQuota() {
  try {
    const [max, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/)
    if (max !== 'max') return Math.max(1, Math.ceil(Number(max) / Number(period)))
  } catch { /* no cgroup v2 quota */ }
  return availableParallelism()
}

const argv = process.argv.slice(2)
const sep = argv.indexOf('--')
if (sep < 0 || sep === argv.length - 1) {
  console.error('usage: test-under-load.mjs [--procs N] [--runs K] -- <command> [args...]')
  process.exit(2)
}
const opts = argv.slice(0, sep)
const command = argv.slice(sep + 1)
const opt = (name, fallback) => {
  const i = opts.indexOf(name)
  return i >= 0 ? Number(opts[i + 1]) : fallback
}
const procs = opt('--procs', cpuQuota())
const runs = opt('--runs', 1)

// Each spinner spins, and between spins checks that this runner is still alive, so a runner
// killed outright (SIGKILL, a lost container) leaves no spinner behind on a shared host.
const SPIN = `const parent = ${process.pid}; for (;;) { for (let i = 0; i < 2e8; i++); try { process.kill(parent, 0) } catch { process.exit(0) } }`
const spinners = Array.from({ length: procs }, () =>
  spawn(process.execPath, ['-e', SPIN], { stdio: 'ignore' }))
const stop = () => { for (const s of spinners) { try { s.kill('SIGKILL') } catch { /* gone */ } } }
process.on('exit', stop)
process.on('SIGINT', () => { stop(); process.exit(130) })
process.on('SIGTERM', () => { stop(); process.exit(143) })

console.log(`[under-load] ${procs} spinning processes; ${runs} run(s) of: ${command.join(' ')}`)
/** One run of the command; the runner stays responsive to signals while it runs (no spawnSync). */
const runOnce = () => new Promise((resolve) => {
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit' })
  child.on('error', () => resolve(1))
  child.on('close', (status) => resolve(status ?? 1))
})
let code = 0
for (let r = 1; r <= runs; r++) {
  const started = Date.now()
  const rc = await runOnce()
  console.log(`[under-load] run ${r}/${runs}: exit ${rc} in ${Math.round((Date.now() - started) / 1000)} s`)
  if (rc !== 0 && code === 0) code = rc
}
stop()
process.exit(code)
