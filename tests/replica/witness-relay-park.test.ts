/**
 * Whether a host's service parks witness relay streams at the companion (src/replica/witness-relay-park.ts, the
 * decision replica/leader-switch-settings.ts takes at each report): the capability first; the experiment on; with it off, only for a
 * witness whose record some machine took (the same test as the witness's own silence), never for one only set up; and
 * with no record file, nothing of the switch is loaded to learn it. (Its own file: a module loaded by an earlier test
 * would hide the proof.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const loaded: string[] = []
vi.mock('../../src/core/leader/switch/local-witnesses.js', async (importActual) => {
  loaded.push('local-witnesses')
  return await importActual()
})

import { shouldParkWitnessRelay } from '../../src/replica/witness-relay-park.js'

const WALNUT = 'walnut-park-1'
let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'witness-park-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const decide = (on: boolean, capability = true) => shouldParkWitnessRelay({ on, walnutId: WALNUT, root, capability: async () => capability })

describe('the park decision of a host\'s service', () => {
  it('no capability: never; the experiment on: always; off with no record file: never, and nothing of the switch loaded', async () => {
    expect(await decide(true, false)).toBe(false)
    expect(await decide(false, false)).toBe(false)
    expect(await decide(true)).toBe(true)
    expect(await decide(false)).toBe(false)
    expect(loaded).toEqual([])
  })

  it('off: a witness only set up (never taken) gets no stream, one whose record a machine took does, a torn record none', async () => {
    const { setUpLocalWitnesses, serveLocalWitness } = await import('../../src/core/leader/switch/local-witnesses.js')
    const { DEFAULT_PERMIT_PARAMS, genesisConfigId } = await import('../../src/core/leader/permit/index.js')
    const list = ['w1', 'w2', 'w3']
    const dir = path.join(root, WALNUT, 'w2')
    setUpLocalWitnesses([{ id: 'w2', dir }], list)
    expect(await decide(false)).toBe(false)
    const grant = { number: 1, kind: 'grant' as const, holder: 'A', by: 'A', nonce: 'a1', validMs: DEFAULT_PERMIT_PARAMS.validMs, list, cfg: genesisConfigId(list), epoch: 0 }
    expect((await serveLocalWitness({ id: 'w2', dir }, { type: 'propose', record: grant }, DEFAULT_PERMIT_PARAMS))?.ok).toBe(true)
    expect(await decide(false)).toBe(true)
    fs.writeFileSync(path.join(dir, 'permit-record.json'), '{"torn')
    expect(await decide(false)).toBe(false)
    // Another Walnut's record is no record of this one.
    expect(await shouldParkWitnessRelay({ on: false, walnutId: 'another-walnut', root, capability: async () => true })).toBe(false)
  })
})
