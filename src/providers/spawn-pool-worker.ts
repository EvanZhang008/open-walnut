/**
 * The spawn pool's thread (spawn-pool.ts): its code as text, which the pool loads into a Worker from
 * a blob (no build entry of its own; the compiled file and the process manager build carry it as
 * this string). It starts the children, reads their output and tells their ends in messages; the
 * message shapes are spawn-pool.ts's onMessage and its calls' sends.
 */
export const WORKER_SOURCE = String.raw`
const cp = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const children = new Map()
// The children that end with the pool (a helper, a streamed child: 'one', or 'group' when it leads
// its own group); a detached start is not in it.
const ends = new Map()
// The pool's shared pid table (op 'init'): a started child's pid goes into its call's cell at once,
// so the pool still knows it if this thread ends before its 'spawn' message is read.
// A cell holds 0 (not begun), -1 (this thread is starting it), -2 (the pool withdrew it: it never
// starts), or the child's pid. Its last cell counts this thread's progress: one up as each start
// begins and as it is over, so the pool tells a busy thread from a stalled one (startOverdue).
let pids = null
const moved = () => { if (pids) Atomics.add(pids, pids.length - 1, 1) }
const wrote = (m, child) => { if (pids && m.slot != null && child && child.pid > 0) Atomics.store(pids, m.slot, child.pid) }
// Claimed right before the start: false when the pool withdrew it first (its caller started it
// elsewhere), so the two never both start it.
const claim = (m) => !(pids && m.slot != null) || Atomics.compareExchange(pids, m.slot, 0, -1) === 0
// Tests only: a cell that holds this thread (Atomics.wait) until the pool lets it go: now, in the
// next detached start right after its claim, or right after it wrote that start's pid; a gate each
// detached start waits at right after its claim, until the pool lets that many through; and a throw
// after the next streamed start.
let stallNext = null
let stallAfterPid = null
let gate = null
let faultNext = false
// A streamed child's output streams ('<id>:<fd>'), and how much of each crossed unacked.
const flows = new Map()
const OUT_WINDOW = 1024 * 1024
const errorOf = (err) => err && ({ message: err.message, code: err.code, killed: err.killed, signal: err.signal, cmd: err.cmd, errno: err.errno, syscall: err.syscall, path: err.path })
// A throw nothing below caught would end this thread, and with it the following of every child:
// told to the pool instead, and the thread runs on.
process.on('uncaughtException', (err) => postMessage({ op: 'fault', error: errorOf(err) }))
process.on('unhandledRejection', (err) => postMessage({ op: 'fault', error: errorOf(err instanceof Error ? err : new Error(String(err))) }))
// The program as the shell will exec it: a missing one is ENOENT, as node's own spawn says, never
// the shell's exit 127; one that is there but cannot run (no execute bit, a directory) is EACCES, as
// node says too (a PATH search goes on past it, and says EACCES only when nothing later runs). A
// relative path (and a relative PATH entry) is the child's cwd's, as for exec.
const resolveExe = (file, env, cwd) => {
  const check = (p) => {
    let st
    try { st = fs.statSync(p) } catch { return 'ENOENT' }
    if (!st.isFile()) return 'EACCES'
    try { fs.accessSync(p, fs.constants.X_OK); return 'ok' } catch { return 'EACCES' }
  }
  const base = cwd || process.cwd()
  if (file.includes('/')) { const p = path.resolve(base, file); const r = check(p); return r === 'ok' ? { exe: p } : { code: r } }
  let code = 'ENOENT'
  for (const dir of String((env && env.PATH) || process.env.PATH || '').split(':')) {
    const p = dir && path.resolve(base, dir, file)
    if (!p) continue
    const r = check(p)
    if (r === 'ok') return { exe: p }
    if (r === 'EACCES') code = 'EACCES'
  }
  return { code }
}
const ERRNO = { ENOENT: -2, EACCES: -13 }
const spawnError = (file, code) => Object.assign(new Error('spawn ' + file + ' ' + code), { code, errno: ERRNO[code], syscall: 'spawn ' + file, path: file })
const umasked = (umask, file, args, options) => {
  if (umask == null) return [file, args]
  const found = resolveExe(file, options && options.env, options && options.cwd)
  if (!found.exe) throw spawnError(file, found.code)
  return ['/bin/sh', ['-c', 'umask ' + umask.toString(8).padStart(3, '0') + ' && exec "$0" "$@"', found.exe, ...args]]
}
// A closed pool's thread stays only to reap the children it started (a process can wait only for
// its own children: one this thread started and nobody waits for is a zombie until the process
// exits), and closes itself once the last one ended.
let retiring = false
const retireIfIdle = () => { if (retiring && children.size === 0) self.close() }
// Every stream of a child has a listener: an EPIPE is that child's matter, never this thread's end.
const guard = (id, child) => {
  if (child.stdin) child.stdin.on('error', (err) => postMessage({ op: 'stdin-error', id, error: errorOf(err) }))
  if (child.stdout) child.stdout.on('error', () => {})
  if (child.stderr) child.stderr.on('error', () => {})
}
// Starts wait in a line per program and go one per turn of this thread, taking the programs in
// turn: a start holds the thread (tens of ms on a loaded Mac), so a burst of one program (a change
// view's git calls) would otherwise hold every other start behind it, and leave the pipes of the
// children already running undrained until their timeouts fired (2026-12-01: a 60 ms ps took 5 s
// and timed out behind such a burst). Between two starts the thread reads its children's output.
const lines = new Map()
const queued = new Map()
let turn = null
// This thread's own lag: a turn that came this late held every child's output and timeout
// (2026-12-02: a 60 ms ps still timed out at 5 s now and then). Told with what ran last.
let lastWork = null
const LAG_TICK_MS = 250
let tickAt = performance.now()
setInterval(() => {
  const now = performance.now()
  const late = now - tickAt - LAG_TICK_MS
  tickAt = now
  if (late >= 1000) postMessage({ op: 'lag', lateMs: Math.round(late), children: children.size, queued: queued.size, last: lastWork })
}, LAG_TICK_MS)
const keyOf = (file) => String(file || '').split('/').pop() || '?'
// A call's line: the one it names (a trigger check's own, so a host run's start never waits behind a
// burst of them), else its program's name.
const lineOf = (m) => m.line || keyOf(m.op === 'execFile' ? m.file : m.command)
const enqueue = (m) => {
  const key = lineOf(m)
  const entry = { m, stdin: [] }
  queued.set(m.id, entry)
  const line = lines.get(key)
  if (line) line.push(entry)
  else lines.set(key, [entry])
  if (!turn) turn = setImmediate(next)
}
const next = () => {
  turn = null
  let key, line
  // A line a cancel emptied leaves the map then, so none is empty here; skip one all the same.
  for (const [k, l] of lines) { if (l.length) { key = k; line = l; break } lines.delete(k) }
  if (!line) return
  const entry = line.shift()
  // The program goes to the back of the turn order; an emptied line leaves it.
  lines.delete(key)
  if (line.length) lines.set(key, line)
  queued.delete(entry.m.id)
  if (lines.size) turn = setImmediate(next)
  const t0 = Date.now()
  moved()
  try { start(entry.m) } catch (err) { postMessage({ op: 'fault', id: entry.m.id, error: errorOf(err) }); return }
  finally { moved(); lastWork = { what: 'start ' + key, ms: Date.now() - t0, at: t0 } }
  // What was written to its stdin before it started reaches it now, in order.
  for (const w of entry.stdin) handle(w)
}
const SIGNAL_NAMES = { 1: 'SIGHUP', 2: 'SIGINT', 3: 'SIGQUIT', 9: 'SIGKILL', 15: 'SIGTERM' }
/** A queued start that is signalled never runs: answered as a child killed by that signal. */
const cancelQueued = (m) => {
  const entry = queued.get(m.id)
  queued.delete(m.id)
  const key = lineOf(entry.m)
  const line = lines.get(key)
  if (line) {
    const i = line.indexOf(entry)
    if (i >= 0) line.splice(i, 1)
    if (!line.length) lines.delete(key)
  }
  answerUnstarted(entry.m, typeof m.signal === 'string' ? m.signal : (SIGNAL_NAMES[m.signal] || 'SIGTERM'))
}
/** A start that never runs, answered as a child killed by the signal before it did anything. */
const answerUnstarted = (m, signal) => {
  if (m.op === 'execFile') {
    const cmd = [m.file, ...(m.args || [])].join(' ')
    postMessage({ op: 'done', id: m.id, error: { message: 'Command failed: ' + cmd, killed: true, signal, code: null, cmd }, stdout: '', stderr: '', exitCode: null, signalCode: signal, spawnFailed: false })
  } else if (m.op === 'spawn') {
    postMessage({ op: 'child-exit', id: m.id, code: null, signal })
    postMessage({ op: 'child-close', id: m.id, code: null, signal })
  } else {
    // A detached start is reachable only by its abort signal before it starts.
    postMessage({ op: 'failed', id: m.id, error: { name: 'AbortError', code: 'ABORT_ERR', message: 'The operation was aborted' } })
  }
}
const handle = (m) => {
  if (m.op === 'execFile' || m.op === 'spawnDetached' || m.op === 'spawn') {
    if (retiring) return
    enqueue(m)
  } else if (queued.has(m.id)) {
    // Signal 0 only asks whether it is there: a queued start is, and stays queued.
    if (m.op === 'signal' || m.op === 'signal-group') { if (m.signal !== 0) cancelQueued(m) }
    else if (m.op === 'stdin' || m.op === 'stdin-end' || m.op === 'stdio-destroy') queued.get(m.id).stdin.push(m)
  } else if (m.op === 'signal') {
    try { children.get(m.id)?.kill(m.signal) } catch {}
  } else if (m.op === 'signal-group') {
    // A detached child leads its own group: the group is signalled here, where its pid is known
    // the moment it starts (the caller may not have heard it yet). Never a pid <= 1 (a broadcast).
    const child = children.get(m.id)
    try { if (child && child.pid > 1) process.kill(-child.pid, m.signal); else child?.kill(m.signal) } catch { try { child?.kill(m.signal) } catch {} }
  } else if (m.op === 'stdio-ack') {
    // The caller took this much in: below the window again, the child's pipe is read on.
    const flow = flows.get(m.id + ':' + m.fd)
    if (flow) {
      flow.inflight -= m.bytes
      if (flow.paused && flow.inflight < OUT_WINDOW) { flow.paused = false; try { flow.stream.resume() } catch {} }
    }
  } else if (m.op === 'stdin') {
    try { children.get(m.id)?.stdin?.write(m.data) } catch {}
  } else if (m.op === 'stdin-end') {
    try { children.get(m.id)?.stdin?.end() } catch {}
  } else if (m.op === 'stdio-destroy') {
    // The caller let go of its end (an ssh whose ControlMaster still holds the pipes): so does this
    // thread, and the child's 'close' follows.
    const child = children.get(m.id)
    try { (m.fd === 0 ? child?.stdin : m.fd === 2 ? child?.stderr : child?.stdout)?.destroy() } catch {}
  } else if (m.op === 'init') {
    pids = new Int32Array(m.pids)
  } else if (m.op === 'test-stall') {
    const cell = new Int32Array(m.cell)
    if (m.where === 'next-start') stallNext = cell
    else if (m.where === 'after-pid') stallAfterPid = cell
    else if (m.where === 'gate') gate = cell
    else Atomics.wait(cell, 0, 0)
  } else if (m.op === 'test-fault-next') {
    faultNext = true
  } else if (m.op === 'retire') {
    // What still waits never starts: the pool answered the rest POOL_CLOSED; a detached start it
    // waits on is answered here (it never ran).
    retiring = true
    for (const entry of queued.values()) {
      if (entry.m.op === 'spawnDetached') postMessage({ op: 'failed', id: entry.m.id, error: { code: 'POOL_CLOSED', message: 'the spawn pool closed before this start ran' } })
    }
    lines.clear()
    queued.clear()
    // A helper or a streamed child ends with the pool (the pool ends the ones it heard of; this
    // reaches one whose start it has not heard of yet), unless its caller let it go (keep). A
    // detached start (spawnDetached) runs on, for the next runtime to adopt.
    const keep = new Set(m.keep || [])
    for (const [id, child] of children) {
      if (!ends.has(id) || keep.has(id) || child.exitCode !== null || child.signalCode !== null) continue
      const group = ends.get(id) === 'group' && child.pid > 1
      try { if (group) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM') } catch {}
      // One that traps TERM is ended too (this thread stays until its children ended).
      setTimeout(() => { if (children.get(id) !== child) return; try { if (group) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL') } catch {} }, 2000) // POOL_KILL_GRACE_MS (spawn-pool.ts)
    }
    retireIfIdle()
  }
}
// A caller's timeout counts from its call, as node's: the time it waited its turn here is spent.
// One whose whole timeout went by in the wait is answered as timed out, never started: a start on a
// loaded Mac costs 100 to 400 ms, for nothing here.
const spentWaiting = (m) => {
  const t = m.options && m.options.timeout
  if (!(t > 0) || !m.at) return true
  const left = t - Math.max(0, Date.now() - m.at)
  if (left <= 0) return false
  m.options.timeout = left
  return true
}
const start = (m) => {
  if (!claim(m)) {
    // Withdrawn: the pool already answered its caller, who started it elsewhere.
    if (m.op === 'spawnDetached') postMessage({ op: 'failed', id: m.id, error: { code: 'POOL_WITHDRAWN', message: 'the caller withdrew this start' } })
    else answerUnstarted(m, 'SIGKILL')
    return
  }
  if (stallNext && m.op === 'spawnDetached') { const cell = stallNext; stallNext = null; Atomics.wait(cell, 0, 0) }
  if (gate && m.op === 'spawnDetached') { let n; while ((n = Atomics.load(gate, 0)) <= 0) Atomics.wait(gate, 0, n); Atomics.sub(gate, 0, 1) }
  if (!spentWaiting(m)) { answerUnstarted(m, (m.options && m.options.killSignal) || 'SIGTERM'); return }
  if (m.op === 'execFile') {
    let child
    try {
      const [file, args] = umasked(m.umask, m.file, m.args, m.options)
      child = cp.execFile(file, args, m.options, (err, stdout, stderr) => {
        children.delete(m.id)
        ends.delete(m.id)
        postMessage({ op: 'done', id: m.id, error: errorOf(err), stdout, stderr, exitCode: child.exitCode, signalCode: child.signalCode, spawnFailed: !child.pid })
        retireIfIdle()
      })
    } catch (err) { postMessage({ op: 'done', id: m.id, error: errorOf(err), stdout: '', stderr: '', spawnFailed: true }); return }
    children.set(m.id, child)
    ends.set(m.id, 'one')
    wrote(m, child)
    guard(m.id, child)
    if (child.pid) postMessage({ op: 'spawn', id: m.id, pid: child.pid })
  } else if (m.op === 'spawn') {
    // Every event crosses in node's order: output, 'exit' and 'close' after the last of it.
    let child
    try { const [file, args] = umasked(m.umask, m.command, m.args, m.options); child = cp.spawn(file, args, m.options) } catch (err) {
      postMessage({ op: 'error', id: m.id, error: errorOf(err) })
      // As node's: a start that failed closes with the negative errno as its code.
      postMessage({ op: 'child-close', id: m.id, code: typeof err.errno === 'number' ? err.errno : null, signal: null })
      return
    }
    children.set(m.id, child)
    ends.set(m.id, m.options && m.options.detached ? 'group' : 'one')
    wrote(m, child)
    if (faultNext) { faultNext = false; throw new Error('a throw after the start (test)') }
    guard(m.id, child)
    // A compact copy, moved (never cloned): a chunk's view may sit in a larger slab.
    // Back-pressure by a window: at most OUT_WINDOW bytes of a stream cross that the caller has not
    // taken in (acked); past it the child's pipe is no longer read, and the child waits, as with node.
    const out = (fd, stream) => {
      const flow = { stream, inflight: 0, paused: false }
      flows.set(m.id + ':' + fd, flow)
      stream.on('data', (chunk) => {
        const data = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice()
        flow.inflight += data.byteLength
        postMessage({ op: 'out', id: m.id, fd, data }, [data.buffer])
        if (flow.inflight >= OUT_WINDOW && !flow.paused) { flow.paused = true; stream.pause() }
      })
    }
    if (child.stdout) out(1, child.stdout)
    if (child.stderr) out(2, child.stderr)
    if (child.pid) postMessage({ op: 'spawn', id: m.id, pid: child.pid })
    child.on('error', (err) => postMessage({ op: 'error', id: m.id, error: errorOf(err) }))
    child.on('exit', (code, signal) => postMessage({ op: 'child-exit', id: m.id, code, signal }))
    child.on('close', (code, signal) => { children.delete(m.id); ends.delete(m.id); flows.delete(m.id + ':1'); flows.delete(m.id + ':2'); postMessage({ op: 'child-close', id: m.id, code, signal }); retireIfIdle() })
  } else if (m.op === 'spawnDetached') {
    let child
    try { const [file, args] = umasked(m.umask, m.command, m.args, m.options); child = cp.spawn(file, args, m.options) } catch (err) { postMessage({ op: 'failed', id: m.id, error: errorOf(err) }); return }
    guard(m.id, child)
    if (!child.pid) {
      // Why comes as 'error' (ENOENT, EACCES): wait for it, briefly.
      let told = false
      const fail = (error) => { if (!told) { told = true; postMessage({ op: 'failed', id: m.id, error }) } }
      child.on('error', (err) => fail(errorOf(err)))
      setTimeout(() => fail({ message: 'spawn failed: no pid' }), 1000)
      return
    }
    children.set(m.id, child)
    wrote(m, child)
    if (stallAfterPid) { const cell = stallAfterPid; stallAfterPid = null; Atomics.wait(cell, 0, 0) }
    postMessage({ op: 'spawn', id: m.id, pid: child.pid })
    child.on('error', (err) => postMessage({ op: 'error', id: m.id, error: errorOf(err) }))
    child.on('exit', (code, signal) => { children.delete(m.id); postMessage({ op: 'exit', id: m.id, code, signal }); retireIfIdle() })
    child.unref()
  }
}
self.onmessage = (event) => {
  const m = event.data
  try { handle(m) } catch (err) { postMessage({ op: 'fault', id: m && m.id, error: errorOf(err) }) }
  // A signal is answered once handled: a thread that does not answer one is taken as stalled (spawn-pool.ts POOL_KILL_ACK_MS).
  if (m && m.ack) postMessage({ op: 'ack', ack: m.ack })
}
`
