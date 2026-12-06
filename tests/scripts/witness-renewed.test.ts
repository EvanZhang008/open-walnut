/**
 * The cross-machine rehearsal's check after each scenario (scripts/leader-switch/remote-rehearsal.ts
 * everyWitnessHoldsLeader): every witness must hold a record of the leader renewed after the scenario's end. A
 * record from before (a leader whose server died: the boot record #9 stays on every witness) fails it; the next
 * renew (#10) passes it. Synthetic witness record files under a temporary folder only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { everyWitnessHoldsLeader } from '../../scripts/leader-switch/remote-rehearsal.js'
import { Checks } from '../../scripts/leader-switch/rehearsal.js'
import type { Machine } from '../../scripts/leader-switch/world.js'

const WALNUT = 'walnut-test'
const IDS = ['w-a', 'w-b', 'w-k']
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'witness-renewed-'))
  dirs.push(root)
  const home = path.join(root, 'b-home')
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home, 'config.yaml'), '{}\n')
  const witnessRoot = Object.fromEntries(IDS.map((id) => [id, path.join(root, 'witness', id)]))
  const hold = (n: number) => {
    for (const id of IDS) {
      const dir = path.join(witnessRoot[id]!, WALNUT, id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'permit-record.json'), JSON.stringify({ held: { number: n, kind: 'renew', holder: 'machine-b', by: 'machine-b', nonce: 'n1' } }))
    }
  }
  const leader = { id: 'machine-b', home } as Machine
  const other = { id: 'machine-a', home: path.join(root, 'a-home') } as Machine
  return { x: { c: new Checks(), w: { witnessIds: IDS, witnessRoot }, roles: { leader, other } }, hold }
}

describe('every witness holds a record of the leader renewed after the scenario', () => {
  it('fails when every witness still holds the record it held at the scenario\'s end (#9, then #9)', async () => {
    const { x, hold } = world()
    hold(9)
    await everyWitnessHoldsLeader(x, 'scenario', WALNUT, { withinMs: 2_500 })
    expect(x.c.all).toHaveLength(1)
    expect(x.c.all[0]!.ok).toBe(false)
    expect(x.c.all[0]!.detail).toContain('w-a #9 renew of machine-b by machine-b/n1 (#9 at the end)')
  }, 20_000)

  it('passes once the leader renews after it (#9, then #10)', async () => {
    const { x, hold } = world()
    hold(9)
    // Written well after the first read of the records (the "at the end" one), which a loaded machine may delay.
    const renew = setTimeout(() => hold(10), 1_500)
    try {
      await everyWitnessHoldsLeader(x, 'scenario', WALNUT, { withinMs: 6_000 })
    } finally { clearTimeout(renew) }
    expect(x.c.all).toHaveLength(1)
    expect(x.c.all[0]!.ok).toBe(true)
    expect(x.c.all[0]!.detail).toContain('w-k #10 renew of machine-b by machine-b/n1 (#9 at the end)')
  }, 20_000)
})
