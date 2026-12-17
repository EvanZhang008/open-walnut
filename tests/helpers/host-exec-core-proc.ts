/**
 * A host-exec core in a process of its own, as a daemon runs it: a test kills it (SIGKILL, as a
 * crash or a forced end does) and starts the next one on the same state dir, to prove that a
 * detached run outlives the daemon that started it (src/providers/detached-run.ts).
 *
 * Usage: bun host-exec-core-proc.ts <stateDir> <taskDirRoot> <home>. One JSON request per stdin
 * line, `{id, op, req}` with op run | read | kill | list | script; one JSON answer per line,
 * `{id, ok, value}` or `{id, ok: false, error, code}`. It prints `{ready: true, pid}` first.
 * HOST_EXEC_PROC_NO_PS=1: ps never answers here (a daemon that dies before it learned a run's start).
 * HOST_EXEC_PROC_DIE_AT=<point>: this process kills itself (SIGKILL, as a crash) inside one write
 * of a detached script's files, at the moment that write leaves the least on disk, whichever way
 * the write is made (where the file stands: after its truncate; through a temp file: before its
 * rename). The points:
 *   meta-rewrite  the rewrite of meta.json that carries the child's start time (after the spawn)
 *   start         the start, before the run's folder holds its script and meta.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { createHostExec } from '../../src/providers/host-exec-core.js'

const [stateDir, taskDirRoot, home] = process.argv.slice(2)

const dieAt = process.env.HOST_EXEC_PROC_DIE_AT
if (dieAt) {
  const die = (): Promise<never> => { process.kill(process.pid, 'SIGKILL'); return new Promise<never>(() => {}) }
  const scripts = path.join(stateDir!, 'host-script') + path.sep
  const name = (p: unknown): string => (typeof p === 'string' && p.startsWith(scripts) ? path.basename(p) : '')
  const startTime = (text: unknown): boolean => String(text).includes('"lstart"')
  // The module's own functions, replaced for this process: the core calls them through fs.promises.
  const io = fs.promises as unknown as { writeFile: (...a: unknown[]) => Promise<void>; rename: (...a: unknown[]) => Promise<void> }
  const writeFile = io.writeFile.bind(io)
  const rename = io.rename.bind(io)
  io.writeFile = async (file, data, opts) => {
    // A file written where it stands: a writeFile truncates it first, and the process dies there.
    if (dieAt === 'meta-rewrite' && name(file) === 'meta.json' && startTime(data)) { fs.writeFileSync(file as string, ''); await die() }
    // The run's folder is made and nothing is in it yet.
    if (dieAt === 'start' && name(file) === 'script') await die()
    return writeFile(file, data, opts)
  }
  io.rename = async (from, to) => {
    // A file written through a temp file: the temp is whole, and the process dies before its rename.
    if (dieAt === 'meta-rewrite' && name(to) === 'meta.json' && startTime(fs.readFileSync(from as string, 'utf8'))) await die()
    // The run's folder is whole under its temp name, and the process dies before it is put in place.
    if (dieAt === 'start' && /^hs-[A-Za-z0-9_-]+$/.test(name(to))) await die()
    return rename(from, to)
  }
}

const core = createHostExec({
  spawn, killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
  shell: '/bin/sh', home: home!, taskDirRoot: taskDirRoot!, stateDir: stateDir!,
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home! }, promptProbe: null,
  ...(process.env.HOST_EXEC_PROC_NO_PS === '1' ? { processStart: async () => null } : {}),
})
const write = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n')
const ops: Record<string, (req: never) => Promise<unknown>> = {
  run: core.run as never, read: core.read as never, kill: core.kill as never, list: core.list as never, script: core.script as never,
  counts: (async () => ({ running: core.running(), holding: core.holding(), detached: core.detachedRunning(), scripts: core.scripts(), detachedScripts: core.detachedScripts() })) as never,
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg: { id: number; op: string; req: unknown }
  try { msg = JSON.parse(line) } catch { return }
  const op = ops[msg.op]
  if (!op) return write({ id: msg.id, ok: false, error: `unknown op ${msg.op}` })
  op(msg.req as never).then(
    (value) => write({ id: msg.id, ok: true, value }),
    (err: Error & { code?: string }) => write({ id: msg.id, ok: false, error: err.message, code: err.code }),
  )
})
write({ ready: true, pid: process.pid })
