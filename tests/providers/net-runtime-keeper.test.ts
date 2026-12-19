/**
 * walnut-net runs on the one runtime that has a keeper (native/walnut-net/src/runtime.rs).
 *
 * 2026-12-19: a blocking interface scan held one of walnut-net's two workers in the kernel for
 * 1.5 to 1.9 s, the other worker slept, and every link of that host stood still (history reads
 * of its sessions took 2 to 11 s on the link). The keeper wakes a sleeping worker every 50 ms so
 * the sockets are read whatever call holds a worker. A module that built a runtime of its own
 * would run without it. The behaviour itself is tested by `cargo test` in native/walnut-net
 * (runtime.rs, liveness_tests.rs), which no land runs: this file is the guard a land runs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../native/walnut-net/src')
const read = (name: string): string => fs.readFileSync(path.join(SRC, name), 'utf8')
/**
 * A module's code that ships: its inline test module (`#[cfg(test)] mod tests {` to the end) builds
 * runtimes of its own, and a comment that names a builder builds nothing.
 */
const shipped = (text: string): string =>
  text.split('\n#[cfg(test)]\nmod tests {')[0]!.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n')
const MAKES_A_RUNTIME = ['Builder::new_multi_thread', 'Builder::new_current_thread', 'Runtime::new', '#[tokio::main']

describe('walnut-net runtime keeper', () => {
  const entries = fs.readdirSync(SRC, { withFileTypes: true })
  const modules = entries.filter((e) => e.isFile() && e.name.endsWith('.rs') && !e.name.endsWith('_tests.rs')).map((e) => e.name)

  it('reads every module of the crate', () => {
    expect(modules).toContain('main.rs')
    expect(modules).toContain('runtime.rs')
    expect(modules.length).toBeGreaterThanOrEqual(10)
    // A folder of modules would not be read here: read it too when one appears.
    expect(entries.filter((e) => e.isDirectory()).map((e) => e.name)).toEqual([])
  })

  it.each(modules.filter((f) => f !== 'runtime.rs'))('%s builds no runtime of its own', (name) => {
    const code = shipped(read(name))
    for (const made of MAKES_A_RUNTIME) expect(code.includes(made), `${name} makes a runtime (${made}): build it with runtime::build(), which keeps it`).toBe(false)
  })

  it('main runs on runtime::build(), and build() starts the keeper', () => {
    expect(shipped(read('main.rs'))).toContain('let (rt, _kept) = runtime::build()?;')
    const runtime = shipped(read('runtime.rs'))
    const build = runtime.slice(runtime.indexOf('pub(crate) fn build()'))
    const body = build.slice(0, build.indexOf('\n}\n'))
    expect(body).toContain('new_multi_thread().worker_threads(WORKERS)')
    expect(body).toContain('let kept = keep(rt.handle().clone());')
    expect(Number(/const WORKERS: usize = (\d+)/.exec(runtime)?.[1])).toBeGreaterThanOrEqual(3)
    expect(Number(/const KEEP_EVERY: Duration = Duration::from_millis\((\d+)\)/.exec(runtime)?.[1])).toBeLessThanOrEqual(100)
  })

  it('the keeper hands the runtime its task from a thread of its own, every KEEP_EVERY, behind no other condition', () => {
    const runtime = shipped(read('runtime.rs'))
    const keep = runtime.slice(runtime.indexOf('pub(crate) fn keep('))
    const loop = keep.slice(keep.indexOf('while !k.gone.load(Relaxed) {'), keep.indexOf('} else if !said_stuck'))
    // The whole of the loop up to the spawn: the sleep, then one beat unless the last one still waits.
    expect(loop.split('\n').map((l) => l.trim()).filter(Boolean)).toEqual([
      'while !k.gone.load(Relaxed) {',
      'std::thread::sleep(KEEP_EVERY);',
      'if ran.load(Relaxed) == seq {',
      'seq += 1;',
      'asked = Instant::now();',
      'said_stuck = false;',
      'let beat = Beat { kept: k.clone(), ran: ran.clone(), seq, asked, done: false };',
      'handle.spawn(async move { beat.run() });',
    ])
    expect(keep).toContain('std::thread::Builder::new().name("walnut-net-keeper".into()).spawn(move || {')
  })
})
