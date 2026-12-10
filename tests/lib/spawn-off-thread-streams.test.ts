/**
 * The off-thread spawn's streams and ends (src/lib/spawn-off-thread.ts over spawn-pool.ts): a slow
 * reader holds the child back (back-pressure) and gets every byte, with 'end' before 'close'; a
 * group kill reaches a detached child's grandchild; an abort and a kill before the start end the
 * child; a pool thread that dies ends what it followed, its group, but leaves an unref'd child
 * running; and a thread that keeps dying sends starts back to this thread for a while.
 */
import realCp from 'node:child_process'
import { Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __offThreadPoolForTest, spawn } from '../../src/lib/spawn-off-thread.js'
import { killChildGroup } from '../../src/core/process-group-kill.js'

const isBun = !!process.versions.bun
afterEach(() => { __offThreadPoolForTest.reset() })

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const closed = (child: realCp.ChildProcess) => new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.once('close', (code, signal) => resolve([code, signal])))

describe.skipIf(!isBun)('spawn-off-thread streams and ends', () => {
  it('a slow reader gets every byte, holds the child back, and sees end before close', async () => {
    const total = 32 * 1024 * 1024
    const child = spawn('head', ['-c', String(total), '/dev/zero'])
    const order: string[] = []
    let got = 0
    let mostBuffered = 0
    // One chunk per turn of the loop: far slower than the child writes.
    const slow = new Writable({
      write(chunk: Buffer, _enc, done) {
        got += chunk.length
        mostBuffered = Math.max(mostBuffered, child.stdout!.readableLength)
        setImmediate(done)
      },
    })
    child.stdout!.on('end', () => order.push('end'))
    child.stdout!.pipe(slow)
    const [code] = await closed(child)
    order.push('close')
    expect(code).toBe(0)
    expect(got).toBe(total)
    expect(order).toEqual(['end', 'close'])
    // Without back-pressure most of the 32 MB would wait here; with it, the stream's mark plus the
    // thread's window (1 MB unacked) at most.
    expect(mostBuffered).toBeLessThan(2 * 1024 * 1024)
  })

  it('killChildGroup reaches a detached child\'s grandchild through the pool\'s thread', async () => {
    const child = spawn('sh', ['-c', 'sleep 30 & echo $!; wait'], { detached: true })
    const grandchild = await new Promise<number>((resolve) => child.stdout!.once('data', (d: Buffer) => resolve(Number(String(d).trim()))))
    expect(grandchild).toBeGreaterThan(1)
    try {
      const done = closed(child)
      expect(killChildGroup(child, 'SIGTERM')).toBe(true)
      expect((await done)[1]).toBe('SIGTERM')
      await vi.waitFor(() => expect(alive(grandchild)).toBe(false), { timeout: 5000, interval: 50 })
    } finally { if (alive(grandchild)) process.kill(grandchild, 'SIGKILL') }
  })

  it('a kill before the child started, and an abort, end it: exit by the signal, then close', async () => {
    const early = spawn('sh', ['-c', 'sleep 30'], { detached: true })
    expect(early.pid).toBeUndefined()
    const done = closed(early)
    killChildGroup(early, 'SIGKILL')
    expect((await done)[1]).toBe('SIGKILL')

    const ac = new AbortController()
    const aborted = spawn('sleep', ['30'], { signal: ac.signal })
    const errors: string[] = []
    aborted.on('error', (e) => errors.push(e.name))
    await new Promise((resolve) => aborted.once('spawn', resolve))
    const abortedDone = closed(aborted)
    ac.abort()
    await abortedDone
    expect(errors).toContain('AbortError')
    expect(__offThreadPoolForTest.pending()).toBe(0)
  })

  it('a pool thread that dies ends the children it followed (their group) but leaves an unref\'d one running', async () => {
    const followed = spawn('sh', ['-c', 'sleep 30 & echo $!; wait'], { detached: true })
    const grandchild = await new Promise<number>((resolve) => followed.stdout!.once('data', (d: Buffer) => resolve(Number(String(d).trim()))))
    const left = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
    await new Promise((resolve) => left.once('spawn', resolve))
    left.unref()
    const leftPid = left.pid!
    try {
      const errors: string[] = []
      followed.on('error', (e) => errors.push((e as NodeJS.ErrnoException).code ?? ''))
      left.on('error', () => {})
      const done = closed(followed)
      __offThreadPoolForTest.killThread()
      await done
      expect(errors).toContain('POOL_WORKER_DIED')
      await vi.waitFor(() => expect(alive(grandchild)).toBe(false), { timeout: 5000, interval: 50 })
      expect(alive(leftPid)).toBe(true)
    } finally {
      for (const pid of [grandchild, leftPid]) if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL')
    }
  })

  it('a thread that keeps dying sends starts back to this thread for a while', async () => {
    for (let i = 0; i < 3; i++) {
      const child = spawn('sleep', ['30'])
      child.on('error', () => {})
      await new Promise((resolve) => child.once('spawn', resolve))
      const done = closed(child)
      __offThreadPoolForTest.killThread()
      await done
    }
    expect(__offThreadPoolForTest.tripped()).toBe(true)
    const here = spawn('echo', ['here'])
    expect(here).toBeInstanceOf(realCp.ChildProcess)
    expect((await closed(here))[0]).toBe(0)
  })
})
