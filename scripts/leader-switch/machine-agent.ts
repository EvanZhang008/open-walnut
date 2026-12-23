/**
 * The cross-machine rehearsal's hands on another machine (rehearsal (b), real-world.ts): started there by the
 * driver over one ssh channel, it runs machine-ops.ts operations sent as JSON lines on its stdin and answers each
 * on its stdout (machine-io.ts AgentIO). It is that machine's local driver: the daemon, the host service, a server
 * started by hand, the switch command, the readers of the machine's records all run here, with this process's
 * environment, which keeps every place inside the rehearsal root (checked below before anything runs); an operation
 * that would write outside it is refused (machine-ops.ts placesOutside).
 *
 *   cd <root>/code && env -i <the machine env> <root>/bin/bun scripts/leader-switch/machine-agent.ts
 *
 * Its stdin's end (the driver gone, the ssh channel closed) or SIGTERM or SIGHUP stops what it keeps and ends it.
 *
 * `--dial 127.0.0.1:<port> --token-file <file>`: a candidate behind a NAT (a Mac) cannot be reached by an ssh command, so
 * the agent dials OUT instead: it connects to its own loopback port (the Mac's ssh master carries it to the driver), says
 * `HELLO <token>`, and that socket is its stdin and stdout (mac-dial.ts). It dials loopback only, and ends when the socket
 * closes. What it answers is agent-dial-policy.ts's to decide (dialReply): an error is a code, its text stays in run/agent-errors.txt.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { startKeyOf } from './mac-proc.js'
import { declareOwnKills } from './own-kills.js'

const AGENT_LINE = '\u0001RB '
const argOf = (f: string) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : undefined }
const dial = argOf('--dial')
let out: Writable = process.stdout
let input: Readable = process.stdin
const send = (msg: unknown) => out.write(`${AGENT_LINE}${JSON.stringify(msg)}\n`)
// A module's own print goes to stderr: stdout carries only answers.
for (const k of ['log', 'info', 'debug'] as const) console[k] = (...a: unknown[]) => console.error(...a)

declareOwnKills()
const root = process.env.WALNUT_REHEARSAL_ROOT ?? ''
const inside = (p: string | undefined) => !!p && path.resolve(p).startsWith(`${path.resolve(root)}${path.sep}`)
const places = ['HOME', 'TMPDIR', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'WALNUT_REHEARSAL_PIDS'] as const
const outside = places.filter((k) => !inside(process.env[k]))
if (!path.isAbsolute(root) || path.resolve(root).split(path.sep).filter(Boolean).length < 2 || outside.length || process.env.OPEN_WALNUT_HOME) {
  console.error(`machine-agent: refusing to run: WALNUT_REHEARSAL_ROOT ${JSON.stringify(root)} must be an absolute folder at least two levels deep, ${outside.join(', ') || 'every place'} inside it, OPEN_WALNUT_HOME unset`)
  process.exit(2)
}
// Its own start key, which the cleanup and C0 follow it by: a process list that cannot be read stops it here (on a Mac's sandbox,
// a setuid ps is refused: run 312589's agent ran on with a null key, and C0 followed none of the run's pids).
const tick = (() => { try { return startKeyOf(process.pid) } catch (err) { console.error(`machine-agent: refusing to run: ${(err as Error).message}`); process.exit(2) } })()
fs.appendFileSync(process.env.WALNUT_REHEARSAL_PIDS!, `${JSON.stringify({ pid: process.pid, tick, what: 'agent', argv: process.argv, at: new Date().toISOString() })}\n`, { mode: 0o600 })

const { runOp, OPS, placesOutside, recordDescendants, ofTheRun } = await import('./machine-ops.js')
// A dialed-in agent (the Mac, and the fake Mac): every operation in a class of agent-dial-policy.ts, and nothing of the account
// outside the run in any answer (the Mac's processes are judged here: mac-watch.ts).
const policy = dial ? await import('./agent-dial-policy.js') : null
const keepError = policy ? (text: string) => fs.appendFileSync(path.join(root, policy.AGENT_ERRORS), text, { mode: 0o600 }) : null
// Every process below the run's records, as it runs (machine-ops.ts descendantsOf): most of B's daemon's children end before C0
// lists the run's processes, and each one the sandbox denies is the run's (Mac run c7a0ba). Every 2 s, never blocking an exit.
setInterval(() => { try { recordDescendants() } catch (err) { console.error(`machine-agent: the descendant record failed: ${(err as Error).message}`) } }, 2000).unref()

let ending = false
async function end(code: number): Promise<never> {
  if (!ending) { ending = true; await OPS.stopAllKept().catch(() => {}) }
  process.exit(code)
}
process.on('SIGTERM', () => { void end(0) })
process.on('SIGHUP', () => { void end(0) })

if (dial) {
  const tokenFile = argOf('--token-file')
  if (!tokenFile || !inside(tokenFile)) { console.error('machine-agent: --dial needs --token-file inside the rehearsal root'); process.exit(2) }
  const { dialDriver } = await import('./mac-dial.js')
  // The only port it dials is the plan's control tunnel (the staged plan, in the root): never the production's, never another.
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(root, 'run', 'plan.json'), 'utf8')) as { control: number }
    if (dial !== `127.0.0.1:${plan.control}`) { console.error(`machine-agent: --dial ${dial} is not the plan's control port ${plan.control}`); process.exit(2) }
  } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') { console.error(`machine-agent: the plan could not be read: ${(err as Error).message}`); process.exit(2) } }
  const sock = await dialDriver(dial, fs.readFileSync(tokenFile, 'utf8').trim(), { log: (s) => console.error(s) })
  out = sock
  input = sock
  console.log('agent: dialed')
}

send({ id: 0, ok: true, value: { pid: process.pid, bun: process.versions.bun ?? process.version, platform: `${process.platform}-${process.arch}`, cwd: process.cwd(), repo: path.resolve(import.meta.dirname, '../..') } })

let buf = ''
input.setEncoding('utf8')
input.on('data', (d: string) => {
  buf += d
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line.trim()) continue
    if (policy) { void policy.dialReply(line, { root, ofRun: ofTheRun, run: (op, args) => runOp(op as Parameters<typeof runOp>[0], args as never), keep: keepError! }).then(send); continue }
    let req: { id: number; op: string; args: unknown[] }
    try { req = JSON.parse(line) } catch { console.error(`machine-agent: unreadable request ${line.slice(0, 200)}`); continue }
    // A writing operation that names a place outside the root (a path of the other machine sent here) is refused.
    const outsideRoot = placesOutside(req.op, req.args ?? [], root)
    if (outsideRoot.length) { send({ id: req.id, ok: false, error: `machine-agent: refused, outside the rehearsal root ${root}: ${outsideRoot.join('; ')}` }); continue }
    void runOp(req.op as Parameters<typeof runOp>[0], (req.args ?? []) as never)
      .then((value) => send({ id: req.id, ok: true, value: value ?? null }))
      .catch((err: unknown) => send({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) }))
  }
})
input.on('end', () => { void end(0) })
input.on('close', () => { void end(0) })
