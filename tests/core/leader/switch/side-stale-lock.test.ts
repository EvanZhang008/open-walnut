/** LocalSide.runningServer (src/core/leader/switch/side.ts): the pid stopServer signals is the server that wrote the home's lock. */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalSide } from '../../../../src/core/leader/switch/side.js'
import { linuxPidNamespace, linuxStartMark } from '../../../../src/lib/proc-mark.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'side-stale-lock-'))
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })
const running = (lock: Record<string, unknown>) => {
  fs.writeFileSync(path.join(home, 'server.lock.json'), JSON.stringify({ pid: process.pid, port: 4999, startedAt: new Date(0).toISOString(), ...lock }))
  return new LocalSide({ id: 'machine-a', home, port: 4999 } as ConstructorParameters<typeof LocalSide>[0]).runningServer()
}

describe('the server a switch may stop', () => {
  it.skipIf(process.platform !== 'linux')('is not a process that has the pid now but did not write the lock', () => {
    expect(running({ mark: `${linuxPidNamespace()}|another-boot:1` })).toBeNull()
    expect(running({ mark: `${linuxPidNamespace()}|${linuxStartMark(process.pid)}` })).toEqual({ pid: process.pid, port: 4999 })
  })
  it('is the live pid of a lock with no mark (macOS)', () => {
    expect(running({})).toEqual({ pid: process.pid, port: 4999 })
  })
})
