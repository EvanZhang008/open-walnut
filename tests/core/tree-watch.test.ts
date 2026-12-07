/**
 * A recursive fs.watch's close never holds a stopping server's loop (src/core/tree-watch.ts).
 *
 * 2026-12-07: on macOS, Bun's close of the last recursive watcher waited 5.7 s for its FSEvents
 * thread on the loop thread during a deploy's teardown, and the 7 s shutdown bail cut the
 * teardown before the HTTP close (the Health page counts it as a cut-off shutdown).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { watchTree } from '../../src/core/tree-watch.js'

const ROOT = path.resolve(__dirname, '../..')

function fakeWatcher() {
  const w = Object.assign(new EventEmitter(), { close: vi.fn(), unref: vi.fn() })
  let listener: ((event: string, filename: string | null) => void) | null = null
  const spy = vi.spyOn(fs, 'watch').mockImplementation(((_dir: string, _opts: unknown, l: typeof listener) => {
    listener = l
    return w
  }) as unknown as typeof fs.watch)
  return { w, spy, fire: (name: string) => listener?.('change', name) }
}

afterEach(() => { vi.restoreAllMocks() })

describe('watchTree', () => {
  it('opens one recursive watch and hears its events and errors until closed', () => {
    const { w, spy, fire } = fakeWatcher()
    const events: string[] = []
    const errors: string[] = []
    const t = watchTree('/x', (_e, f) => { events.push(String(f)) }, (err) => { errors.push(err.message) })
    expect(spy).toHaveBeenCalledWith('/x', { recursive: true }, expect.any(Function))
    fire('a.md')
    w.emit('error', new Error('gone'))
    t.close()
    fire('b.md')
    // Still heard after close, so a late error is never an uncaught exception.
    expect(() => w.emit('error', new Error('after'))).not.toThrow()
    expect(events).toEqual(['a.md'])
    expect(errors).toEqual(['gone'])
  })

  it('a plain close closes the native watcher', () => {
    const { w } = fakeWatcher()
    watchTree('/x', () => {}, () => {}).close()
    expect(w.close).toHaveBeenCalledTimes(1)
    expect(w.unref).not.toHaveBeenCalled()
  })

  it('a close the exit will finish leaves the native close to it, once', () => {
    const { w, fire } = fakeWatcher()
    const events: string[] = []
    const t = watchTree('/x', (_e, f) => { events.push(String(f)) }, () => {})
    t.close({ leaveToExit: true })
    t.close()
    fire('late.md')
    expect(w.close).not.toHaveBeenCalled()
    expect(w.unref).toHaveBeenCalledTimes(1)
    expect(events).toEqual([])
  })

  it('a real watch on a directory closes cleanly both ways', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-watch-'))
    try {
      expect(() => watchTree(dir, () => {}, () => {}).close()).not.toThrow()
      expect(() => watchTree(dir, () => {}, () => {}).close({ leaveToExit: true })).not.toThrow()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('only a stop whose caller exits leaves the close to the exit', () => {
  const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')

  it('stopServer passes its endsProcess, and nothing else, to the notes watcher', () => {
    expect(server).toContain('notesWatcherHandle.stop({ leaveToExit: opts.endsProcess === true })')
  })

  // A command that stops the server and then exits says so; one that runs on (a demo) does not.
  it('every command that stops the server and then exits passes endsProcess: true', () => {
    const dir = path.join(ROOT, 'src/commands')
    const missing: string[] = []
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, '')
      const calls = [...text.matchAll(/\bstopServer\((\{[^)]*\})?\)/g)]
      if (!calls.length || !/process\.exit\(/.test(text)) continue
      for (const c of calls) if (!/endsProcess:\s*true/.test(c[1] ?? '')) missing.push(`${f}: ${c[0]}`)
    }
    expect(missing).toEqual([])
  })
})

describe('every recursive fs.watch goes through watchTree', () => {
  it('no file but tree-watch.ts opens a recursive watch', () => {
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(ts|tsx|mts|js|mjs)$/.test(f))
    const offenders: string[] = []
    for (const f of files) {
      if (f === path.join('core', 'tree-watch.ts')) continue
      const text = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')
      // A watch( call whose arguments (one level of nested parens) name recursive at all ({ recursive }, an expression).
      if (/\bwatch\s*\((?:[^()]|\([^()]*\))*?\brecursive\b/.test(text)) offenders.push(f)
    }
    expect(offenders, 'open it with watchTree (src/core/tree-watch.ts): its close never holds a stopping server').toEqual([])
  })

  it('the scan sees the one it allows', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/core/tree-watch.ts'), 'utf8')
    expect(/\bwatch\s*\((?:[^()]|\([^()]*\))*?\brecursive\b/.test(text)).toBe(true)
  })
})
