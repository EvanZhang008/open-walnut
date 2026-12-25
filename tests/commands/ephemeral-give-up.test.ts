import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { endServerThenRemove } from '../../src/commands/ephemeral-start.js'
import { ownGroups } from '../helpers/own-process-group.js'

// A launcher that gave up on its server removed the snapshot while the server still ran; the
// server kept writing its stores as it shut down, and part of the user's data copy stayed behind
// with no control file and no registry row (2026-12-19: 722 files, 127 MB).
describe('a server the ephemeral launcher gives up on', () => {
  // Every stand-in leads a group of its own (spawned detached, as the launcher spawns the server)
  // and names this root on its command line.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eph-giveup-'))
  const groups = ownGroups(root)
  afterEach(() => { groups.killAll() })
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })
  let n = 0
  const snapshot = () => {
    const d = path.join(root, `snap-${n++}`)
    fs.mkdirSync(d)
    fs.mkdirSync(path.join(d, 'cache'))
    fs.writeFileSync(path.join(d, 'search.sqlite'), 'x')
    return d
  }
  // A stand-in server: writes into the snapshot until it is told to stop, and once more on its way out
  // (or never stops on SIGTERM, with ignoreTerm).
  const server = (dir: string, ignoreTerm: boolean) => new Promise<ChildProcess>((resolve) => {
    const code = `
      const fs = require('fs'), path = require('path'); const dir = ${JSON.stringify(dir)}; let n = 0
      const write = () => { try { fs.mkdirSync(path.join(dir, 'stores'), { recursive: true }); fs.writeFileSync(path.join(dir, 'stores', 'f' + (n++)), 'y') } catch {} }
      const t = setInterval(write, 5)
      process.on('SIGTERM', () => { ${ignoreTerm ? '' : 'clearInterval(t); write(); setTimeout(() => { write(); process.exit(0) }, 50)'} })
      process.stdout.write('up\\n')`
    const k = groups.spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    k.stdout!.once('data', () => resolve(k))
  })
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

  it('ends a server that writes while it shuts down, then removes the whole snapshot', async () => {
    const dir = snapshot()
    const k = await server(dir, false)
    expect(await endServerThenRemove(k.pid!, dir, { termWaitMs: 3000, killWaitMs: 1000 })).toBe(true)
    expect(fs.existsSync(dir)).toBe(false)
    expect(alive(k.pid!)).toBe(false)
  })

  it('kills one that ignores SIGTERM, and still removes the snapshot', async () => {
    const dir = snapshot()
    const k = await server(dir, true)
    expect(await endServerThenRemove(k.pid!, dir, { termWaitMs: 300, killWaitMs: 2000 })).toBe(true)
    expect(fs.existsSync(dir)).toBe(false)
    expect(alive(k.pid!)).toBe(false)
  })

  // The server leads a process group (spawned detached, as the launcher does); a worker of it that
  // writes into the snapshot and ignores SIGTERM ends with it.
  it('ends the server\'s whole process group, a writing worker of it included', async () => {
    const dir = snapshot()
    const code = `
      const { spawn } = require('child_process')
      const w = spawn(process.execPath, ['-e', ${JSON.stringify(`const fs = require('fs'), path = require('path'); let n = 0; process.on('SIGTERM', () => {}); setInterval(() => { try { fs.mkdirSync(path.join(${JSON.stringify(dir)}, 'w'), { recursive: true }); fs.writeFileSync(path.join(${JSON.stringify(dir)}, 'w', 'f' + (n++)), 'z') } catch {} }, 5); process.stdout.write('w\\n')`)}], { stdio: ['ignore', 'pipe', 'ignore'] })
      w.stdout.once('data', () => { process.stdout.write(w.pid + '\\n') })
      process.on('SIGTERM', () => process.exit(0))
      setInterval(() => {}, 1000)`
    const k = groups.spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const worker = Number(await new Promise<string>((resolve) => k.stdout!.once('data', (b) => resolve(String(b).trim()))))
    expect(worker).toBeGreaterThan(1)
    expect(await endServerThenRemove(k.pid!, dir, { termWaitMs: 500, killWaitMs: 3000 })).toBe(true)
    expect(fs.existsSync(dir)).toBe(false)
    expect(alive(worker)).toBe(false)
  })

  it('removes the snapshot of a server that is already gone', async () => {
    const dir = snapshot()
    expect(await endServerThenRemove(0, dir)).toBe(true)
    expect(fs.existsSync(dir)).toBe(false)
  })

  // The class: once the server is spawned, no path of the launcher removes its snapshot or signals it
  // by hand, and a snapshot that could not be removed keeps its registry row for the reaper.
  it('the launcher removes a spawned server\'s snapshot only through endServerThenRemove', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/commands/web-ephemeral.ts'), 'utf8')
    const spawned = src.indexOf('// 6. Poll for ephemeral.json')
    expect(spawned).toBeGreaterThan(0)
    const after = src.slice(spawned, src.indexOf('\n}\n', spawned))
    expect(after).not.toMatch(/rmSync\(tmpDir|rm\(tmpDir|removeTree(?:Sync)?\(tmpDir|process\.kill\(childPid/)
    expect(after).toMatch(/await endServerThenRemove\(ended \? 0 : childPid, tmpDir\)/)
    expect(after).toMatch(/if \(gone\) unregisterEphemeralDir\(registryFile, tmpDir\)/)
  })
})
