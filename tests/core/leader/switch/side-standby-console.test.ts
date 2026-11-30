/**
 * A standby the switch starts (side.ts LocalSide.startStandby: a rollback on the machine that handed the leader over,
 * or the old home after the stop) that finds this machine's console on its port (handed-over.ts): it gives the port up
 * and stays the standby, holding the machine's session runtime, with no pid file. The start counts it as started.
 * 2026-11-30: the remote rehearsal's failed trial on the old machine, whose console stood, waited 60 s for a pid file,
 * then killed that standby, and the machine's daemon went with it (the old leader's next standby batches never landed).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalSide } from '../../../../src/core/leader/switch/side.js'
import { SERVED_LINE } from '../../../../src/core/leader/switch/handed-over.js'
import { alive } from '../../../../src/core/trial-start/process.js'

const LINE = 'Walnut console listening on http://localhost:47502: served by this machine\'s replica of machine-b (pid 20247); this home handed the leader over (switch 20261130T194308-15d2b7)'

function machineIn(dir: string, script: string) {
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  return new LocalSide({ id: 'machine-a', home, standbyDir: path.join(dir, 'standby'), port: 1, start: ['/bin/sh', '-c', script], env: { WALNUT_MACHINE_ID_FILE: path.join(dir, 'machine-id') } })
}

describe('a standby the switch starts beside this machine\'s console', () => {
  it('the console line is what the standby prints beside the console, and nothing else is', () => {
    expect(SERVED_LINE.test(LINE)).toBe(true)
    expect(SERVED_LINE.test(`12:00:00 INF [web] something\n${LINE}\n`)).toBe(true)
    expect(SERVED_LINE.test('Walnut standby listening on http://localhost:47502: this machine handed the leader to machine-b')).toBe(false)
  })

  it('is started: it said the console holds its port, and it runs (no pid file, nothing killed)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'side-console-'))
    const side = machineIn(dir, `echo "${LINE.replace(/"/g, '\\"')}"; exec sleep 600`)
    try {
      const r = await side.startStandby(10_000)
      expect(r.ok, r.ok ? '' : r.why).toBe(true)
      const pid = (r as { pid: number }).pid
      expect(alive(pid)).toBe(true)
      expect(side.standbyServer()).toBeNull()
      process.kill(pid, 'SIGTERM')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a line an earlier start left in the same output file counts for nothing: a start that says nothing times out', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'side-console-'))
    const side = machineIn(dir, 'exec sleep 600')
    try {
      const out = path.join(dir, 'leader-instance', fs.readdirSync(dir).includes('leader-instance') ? '' : '')
      // The output file of this home's standby (machine-id.ts standbyServerFile), with an old run's line in it.
      const { standbyServerFile } = await import('../../../../src/core/leader/switch/machine-id.js')
      const file = standbyServerFile(path.join(dir, 'home'), { WALNUT_MACHINE_ID_FILE: path.join(dir, 'machine-id') }).replace(/\.json$/, '.log')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${LINE}\n`)
      void out
      const r = await side.startStandby(2_000)
      expect(r.ok).toBe(false)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
