/**
 * The Swift helper inside the app (native/helper): started when something asks for it, spoken to in
 * lines of JSON (native/helper/HelperLine.swift says which), ended when nobody needs it.
 *
 * It is kept running while it holds the dictation key (`keep`), and started again when it dies then;
 * after a few deaths in ten minutes it stays off until something asks for it later. Otherwise it
 * ends some minutes after the last question. It ends with this app however the app ends: its input
 * closes. No Electron here, so tests/desktop/electron-native.test.ts runs it against a fake helper.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

export interface HelperRequest { op: string; body?: unknown }

export interface HelperOptions {
  /** What the person knows it as, in a refusal they may read. */
  name?: string
  command: string
  args?: string[]
  log(event: string, fields?: Record<string, unknown>): void
  /** Every event the helper sends but its log lines, which go to `log`. */
  onEvent(event: string, fields: Record<string, unknown>): void
  /** What each new helper is told first (the server's port, whether the keys are ours). */
  greeting(): HelperRequest[]
  /** How long an answer may take, how long an unneeded helper stays, and the waits before it is started again. */
  deadlineMs?: number
  idleMs?: number
  restartMs?: number[]
}

export interface Helper {
  /** Asks, and starts the helper first when it is not running. */
  ask(op: string, body?: unknown, deadlineMs?: number): Promise<unknown>
  /** The same for a helper that already runs; a later one hears it in its greeting. */
  tell(op: string, body?: unknown): void
  /** On: runs from now on, whatever happens to it. Off: ends once unneeded. */
  keep(on: boolean): void
  /** The app is quitting: nothing is started any more. */
  stop(): void
}

const DEATHS_WINDOW_MS = 600_000
const LINE_MAX = 1_000_000

interface Waiting { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
interface Running { child: ChildProcessWithoutNullStreams; waiting: Map<number, Waiting>; ending: boolean }

export function makeHelper(options: HelperOptions): Helper {
  const { name = 'Walnut dictation', deadlineMs = 15_000, idleMs = 300_000, restartMs = [1000, 5000, 30_000] } = options
  let running: Running | null = null
  let nextId = 1
  let kept = false
  let stopped = false
  let deaths: number[] = []
  let idle: NodeJS.Timeout | undefined
  let restart: NodeJS.Timeout | undefined

  function end(r: Running, why: string): void {
    if (r.ending) return
    r.ending = true
    if (running === r) running = null
    for (const w of r.waiting.values()) { clearTimeout(w.timer); w.reject(new Error(why)) }
    r.waiting.clear()
    r.child.stdin.end()
    // Its closed input ends it; this is for one that hangs.
    const kill = setTimeout(() => r.child.kill('SIGKILL'), 2000)
    r.child.once('exit', () => clearTimeout(kill))
  }

  function died(r: Running, fields: Record<string, unknown>): void {
    if (r.ending) return
    end(r, `${name} stopped.`)
    const now = Date.now()
    deaths = [...deaths.filter((t) => now - t < DEATHS_WINDOW_MS), now]
    options.log('helper_died', { ...fields, inTenMinutes: deaths.length })
    if (!kept || stopped) return
    const wait = restartMs[deaths.length - 1]
    if (wait === undefined) return options.log('helper_given_up')
    options.log('helper_restarting', { inMs: wait })
    clearTimeout(restart)
    restart = setTimeout(() => { if (kept && !running) start() }, wait)
  }

  function read(r: Running, line: string): void {
    let m: { id?: unknown; value?: unknown; error?: unknown; event?: unknown; name?: unknown; fields?: unknown }
    try { m = JSON.parse(line) as typeof m } catch { m = {} }
    if (typeof m?.id === 'number') {
      const w = r.waiting.get(m.id)
      if (!w) return
      r.waiting.delete(m.id)
      clearTimeout(w.timer)
      if (typeof m.error === 'string') w.reject(new Error(m.error))
      else w.resolve(m.value ?? null)
    } else if (m?.event === 'log' && typeof m.name === 'string') options.log(m.name, m.fields as Record<string, unknown> | undefined)
    else if (typeof m?.event === 'string') {
      const { event, ...fields } = m
      options.onEvent(event as string, fields)
    } else options.log('helper_line_unread', { bytes: line.length })
  }

  function start(): Running {
    clearTimeout(restart)
    const child = spawn(options.command, options.args ?? [], { stdio: ['pipe', 'pipe', 'pipe'] })
    const r: Running = { child, waiting: new Map(), ending: false }
    running = r
    options.log('helper_started', { pid: child.pid })
    let tail = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()!
      for (const line of lines) if (line && !r.ending) read(r, line)
      if (tail.length > LINE_MAX) died(r, { why: 'line too long' })
    })
    let said = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { said = (said + chunk).slice(-1000) })
    child.stdin.on('error', () => { /* it is gone; `exit` says so */ })
    child.on('error', (err) => died(r, { why: err.message }))
    child.on('exit', (code, signal) => died(r, { code, signal, stderr: said }))
    for (const g of options.greeting()) send(r, g.op, g.body, deadlineMs).catch(() => {})
    return r
  }

  function send(r: Running, op: string, body: unknown, deadline: number): Promise<unknown> {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        r.waiting.delete(id)
        options.log('helper_no_answer', { op, ms: deadline })
        reject(new Error(`${name} did not answer in time.`))
        // One slow answer, or a helper that hangs? A hung one would keep the key and do nothing.
        if (op === 'ping') died(r, { why: 'no answer' })
        else if (!r.ending) send(r, 'ping', undefined, deadlineMs).catch(() => {})
      }, deadline)
      r.waiting.set(id, { resolve, reject, timer })
      r.child.stdin.write(JSON.stringify({ id, op, body: body ?? null }) + '\n')
    })
  }

  function endLater(): void {
    clearTimeout(idle)
    if (kept || !running) return
    idle = setTimeout(() => {
      if (kept || !running) return
      if (running.waiting.size > 0) return endLater()
      options.log('helper_ended_unused')
      end(running, `${name} ended.`)
    }, idleMs)
    idle.unref()
  }

  return {
    async ask(op, body, deadline = deadlineMs) {
      if (stopped) throw new Error('Walnut is quitting.')
      try { return await send(running ?? start(), op, body, deadline) } finally { endLater() }
    },
    tell(op, body) { if (running) send(running, op, body, deadlineMs).catch(() => {}) },
    keep(on) {
      kept = on && !stopped
      if (kept) { clearTimeout(idle); if (!running) start() } else { clearTimeout(restart); endLater() }
    },
    stop() {
      stopped = true
      kept = false
      clearTimeout(idle)
      clearTimeout(restart)
      if (running) end(running, 'Walnut is quitting.')
    },
  }
}
