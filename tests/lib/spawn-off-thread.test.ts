/**
 * The server's off-thread execFile, exec and spawn (src/lib/spawn-off-thread.ts): node's names and
 * answers, with the start on the spawn pool's thread. Held here: output, exit codes, ENOENT, a
 * timeout's kill, maxBuffer, promisify's shape, exec under a shell, a streamed spawn (stdout,
 * stderr, stdin, events in node's order, a detached child's group, a descriptor), the caller's
 * env and async context, that the start leaves this thread, and that a waiting call keeps a
 * process alive until it answers.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import realCp from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __offThreadPoolForTest, exec, execFile, spawn } from '../../src/lib/spawn-off-thread.js'

const isBun = !!process.versions.bun
const repoRoot = path.resolve(__dirname, '../..')
afterEach(() => { __offThreadPoolForTest.reset() })

const execFileP = promisify(execFile)
const execP = promisify(exec)

/** Runs a spawned child to its end: what it printed and the events it told, in order. */
function collect(child: realCp.ChildProcess) {
  const events: string[] = []
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (d: string) => { stdout += d })
  child.stderr?.on('data', (d: Buffer) => { stderr += d.toString() })
  child.on('spawn', () => events.push('spawn'))
  child.on('error', (e) => events.push(`error:${(e as NodeJS.ErrnoException).code}`))
  child.on('exit', (code, signal) => events.push(`exit:${code}:${signal}`))
  return new Promise<{ events: string[]; stdout: string; stderr: string; code: number | null }>((resolve) => {
    child.on('close', (code) => { events.push('close'); resolve({ events, stdout, stderr, code }) })
  })
}

describe.skipIf(!isBun)('spawn-off-thread', () => {
  it('execFile: output, exit codes, ENOENT, as node answers', async () => {
    expect(await execFileP('sh', ['-c', 'echo hi'])).toEqual({ stdout: 'hi\n', stderr: '' })
    const failed = await execFileP('sh', ['-c', 'echo bad >&2; echo out; exit 3']).catch((e) => e)
    expect(failed).toBeInstanceOf(Error)
    expect(failed).toMatchObject({ code: 3, killed: false, stdout: 'out\n', stderr: 'bad\n' })
    const missing = await execFileP('walnut-no-such-program-x', []).catch((e) => e)
    expect(missing).toMatchObject({ code: 'ENOENT' })
    const bytes = await execFileP('sh', ['-c', 'printf ab'], { encoding: 'buffer' })
    expect(Buffer.isBuffer(bytes.stdout)).toBe(true)
    // The callback form, with options left out.
    const viaCallback = await new Promise((resolve) => { execFile('echo', ['x'], (err, stdout) => resolve([err, stdout])) })
    expect(viaCallback).toEqual([null, 'x\n'])
  })

  it('a timeout kills the child (killed, SIGTERM); maxBuffer ends it with node\'s error', async () => {
    const slow = await execFileP('sleep', ['5'], { timeout: 100 }).catch((e) => e)
    expect(slow).toMatchObject({ killed: true, signal: 'SIGTERM' })
    const big = await execFileP('sh', ['-c', 'head -c 5000 /dev/zero'], { maxBuffer: 100 }).catch((e) => e)
    expect(big).toBeInstanceOf(Error)
    expect(String(big.code ?? big.message)).toMatch(/MAXBUFFER|maxBuffer/i)
  })

  it('the caller\'s env and cwd, as they are at the call', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'off-thread-')))
    process.env.WALNUT_OFF_THREAD_PROBE = 'first'
    try {
      expect((await execFileP('sh', ['-c', 'echo $WALNUT_OFF_THREAD_PROBE'])).stdout).toBe('first\n')
      // The pool's thread exists now: a later change of process.env still reaches the next child.
      process.env.WALNUT_OFF_THREAD_PROBE = 'second'
      expect((await execFileP('sh', ['-c', 'echo $WALNUT_OFF_THREAD_PROBE'])).stdout).toBe('second\n')
      expect((await execFileP('sh', ['-c', 'echo $X'], { env: { X: 'given', PATH: process.env.PATH } })).stdout).toBe('given\n')
      expect((await execFileP('pwd', [], { cwd: dir })).stdout.trim()).toBe(dir)
    } finally {
      delete process.env.WALNUT_OFF_THREAD_PROBE
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exec runs the command under a shell; its error names the command', async () => {
    expect((await execP('echo a | tr a b')).stdout).toBe('b\n')
    const failed = await execP('exit 4').catch((e) => e)
    expect(failed).toMatchObject({ code: 4, cmd: 'exit 4' })
  })

  it('spawn: stdout, stderr and stdin stream; spawn, exit and close come in node\'s order', async () => {
    const child = spawn('sh', ['-c', 'read line; echo "got $line"; echo err >&2; exit 2'])
    expect(child.pid).toBeUndefined()
    const done = collect(child)
    child.stdin!.end('hello\n')
    const r = await done
    expect(r).toMatchObject({ stdout: 'got hello\n', stderr: 'err\n', code: 2 })
    expect(r.events).toEqual(['spawn', 'exit:2:null', 'close'])
    expect(child.pid).toBeGreaterThan(1)
    expect(child.exitCode).toBe(2)
  })

  it('spawn: a program that is not there is error then close, never exit', async () => {
    const r = await collect(spawn('walnut-no-such-program-x', [], { stdio: ['ignore', 'pipe', 'pipe'] }))
    expect(r.events[0]).toBe('error:ENOENT')
    expect(r.events).not.toContain('exit')
    expect(r.events.at(-1)).toBe('close')
  })

  it('spawn: detached, its group reachable by pid; output to a descriptor of this process; ignore leaves no stream', async () => {
    const child = spawn('sh', ['-c', 'sleep 5'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    expect(child.stdin).toBeNull()
    await new Promise((resolve) => child.once('spawn', resolve))
    const done = collect(child)
    process.kill(-child.pid!, 'SIGTERM')
    expect((await done).events).toContain('exit:null:SIGTERM')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'off-thread-'))
    const file = path.join(dir, 'out')
    const fd = fs.openSync(file, 'w')
    try {
      const toFd = spawn('sh', ['-c', 'echo into-fd'], { stdio: ['ignore', fd, 'pipe'] })
      expect(toFd.stdout).toBeNull()
      expect((await collect(toFd)).code).toBe(0)
      expect(fs.readFileSync(file, 'utf8')).toBe('into-fd\n')
    } finally { fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('spawn: a stream in stdio cannot cross the thread, so that child starts here as node\'s', async () => {
    const child = spawn('echo', ['here'], { stdio: ['ignore', 'pipe', process.stderr] })
    expect(child).toBeInstanceOf(realCp.ChildProcess)
    expect((await collect(child)).stdout).toBe('here\n')
  })

  it('callbacks and listeners run in the caller\'s async context', async () => {
    const als = new AsyncLocalStorage<string>()
    const seen = await Promise.all(['a', 'b'].map((name) => als.run(name, () => new Promise<string[]>((resolve) => {
      const out: string[] = []
      execFile('true', [], () => {
        out.push(`cb:${als.getStore()}`)
        const child = spawn('true', [])
        child.on('close', () => { out.push(`close:${als.getStore()}`); resolve(out) })
      })
    }))))
    expect(seen).toEqual([['cb:a', 'close:a'], ['cb:b', 'close:b']])
  })

  it('a start leaves this thread: 20 at once keep its loop on time', async () => {
    const t = performance.now()
    realCp.spawn('true', [], { stdio: 'ignore' }).on('error', () => {})
    const oneStart = performance.now() - t
    let last = performance.now()
    let late = 0
    const iv = setInterval(() => { const now = performance.now(); late = Math.max(late, now - last - 5); last = now }, 5)
    try {
      await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? execFileP('true', []) : collect(spawn('true', [])))))
    } finally { clearInterval(iv) }
    expect(late).toBeLessThan(Math.max(50, 4 * oneStart))
    expect(__offThreadPoolForTest.pending()).toBe(0)
  })

  // remote-sh.ts: an ssh that leaves a ControlMaster behind exits while the master still holds its
  // pipes; the caller then destroys its ends, and the child must still close.
  it('letting go of pipes a grandchild still holds ends the child: close comes', async () => {
    const child = spawn('sh', ['-c', 'sleep 30 & echo $!'])
    const done = collect(child)
    const exited = new Promise((resolve) => child.once('exit', resolve))
    let grandchild = 0
    child.stdout!.once('data', (d: Buffer) => { grandchild = Number(String(d).trim()) })
    await exited
    try {
      child.stdout!.destroy()
      child.stderr!.destroy()
      expect((await done).events.at(-1)).toBe('close')
      expect(__offThreadPoolForTest.pending()).toBe(0)
    } finally { if (grandchild > 1) process.kill(grandchild, 'SIGKILL') }
  })

  it('a waiting call keeps a process alive until it answers; an unref\'d child does not', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'off-thread-'))
    const run = (name: string, body: string) => {
      const script = path.join(dir, name)
      fs.writeFileSync(script, `import { execFile, spawn } from ${JSON.stringify(path.join(repoRoot, 'src/lib/spawn-off-thread.ts'))}\n${body}\n`)
      return new Promise<string>((resolve, reject) => {
        realCp.execFile(process.execPath, [script], { timeout: 15_000, env: { ...process.env, VITEST: '' } }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
      })
    }
    try {
      expect((await run('alive.ts', `execFile('sh', ['-c', 'sleep 0.3; echo answered'], (err, stdout) => console.log(err ? 'error' : String(stdout).trim()))`)).trim()).toBe('answered')
      // A child left running unref'd (sleep 60) must not keep the process past its last line.
      const left = await run('left.ts', `const c = spawn('sleep', ['60'], { stdio: 'ignore', detached: true }); c.once('spawn', () => { console.log(c.pid); c.unref() })`)
      const pid = Number(left.trim())
      expect(pid).toBeGreaterThan(1)
      try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe.skipIf(!isBun)('spawn-off-thread under vi.mock', () => {
  it('a replaced node:child_process gets the call on this thread', async () => {
    vi.resetModules()
    const fake = vi.fn((_file: string, _args: string[], cb: (e: null, out: string, err: string) => void) => { cb(null, 'faked', ''); return {} })
    vi.doMock('node:child_process', async (importOriginal) => ({ ...(await importOriginal<object>()), execFile: fake }))
    try {
      const mod = await import('../../src/lib/spawn-off-thread.js')
      // A fake with no promisify.custom of its own resolves its first answer, as node's promisify does.
      const out = await promisify(mod.execFile)('git', ['status'])
      expect(out).toBe('faked')
      expect(fake).toHaveBeenCalledWith('git', ['status'], expect.any(Function))
    } finally { vi.doUnmock('node:child_process'); vi.resetModules() }
  })
})
