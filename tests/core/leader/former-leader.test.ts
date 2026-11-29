/**
 * The machine that led before the last switch into a home (src/core/leader/former-leader.ts), read
 * from the switch's own machine-facts record: the newest finished one, with the key its credential is
 * bound to (the switch's host_key) and the key its row has (found by its network id under another
 * name, else the same). One record that does not read hides none of the others. The record the real
 * step writes reads back the same way.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { formerLeader, machineFactsFile } from '../../../src/core/leader/former-leader.js'
import { moveMachineFacts } from '../../../src/core/leader/switch/machine-facts.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const home = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'former-leader-')); dirs.push(h); return h }

describe('the machine that led before the switch', () => {
  it('is the newest finished machine-facts record\'s old machine; none without one', async () => {
    const h = home()
    expect(await formerLeader(h)).toBeNull()
    const dir = path.join(h, 'local', 'leader-switch')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'machine-facts-s1.json'), JSON.stringify({ v: 1, oldMachine: 'old-one', done: true }))
    const past = new Date(Date.now() - 60_000)
    fs.utimesSync(path.join(dir, 'machine-facts-s1.json'), past, past)
    fs.writeFileSync(path.join(dir, 'machine-facts-s2.json'), JSON.stringify({ v: 1, oldMachine: 'evans-mac', done: true }))
    fs.writeFileSync(path.join(dir, 'machine-facts-s3.json'), JSON.stringify({ v: 1, oldMachine: 'unfinished' }))
    expect(await formerLeader(h)).toEqual({ hostKey: 'evans-mac', rowKey: 'evans-mac' })
  })

  it('names the row\'s key apart from the credential\'s, and a record that does not read hides no other', async () => {
    const h = home()
    const dir = path.join(h, 'local', 'leader-switch')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'machine-facts-s1.json'), JSON.stringify({ v: 1, oldMachine: 'mac', oldHost: 'mac-net', done: true, at: '2026-11-01T00:00:00Z' }))
    fs.writeFileSync(path.join(dir, 'machine-facts-s2.json'), '{ cut short')
    expect(await formerLeader(h)).toEqual({ hostKey: 'mac', rowKey: 'mac-net' })
  })

  it('reads the record the real step writes', async () => {
    const h = home()
    fs.writeFileSync(path.join(h, 'config.yaml'), 'hosts:\n  devbox:\n    hostname: devbox.example.invalid\n')
    const r = moveMachineFacts(h, 'sw-1', { oldMachine: 'mac', newMachine: 'devbox' })
    expect(r.alreadyDone).toBe(false)
    expect(fs.existsSync(machineFactsFile(h, 'sw-1'))).toBe(true)
    expect(await formerLeader(h)).toEqual({ hostKey: 'mac', rowKey: 'mac' })
  })
})
