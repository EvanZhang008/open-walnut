import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walnutDevHostProblem } from './walnut-dev-host'

const HOME = '/home/someone'
const has = (...files: string[]) => (p: string) => files.includes(p)
const hostBin = path.join(HOME, 'walnut-dev', 'bin', 'walnut-dev')
const offloadBin = path.join(HOME, 'walnut-dev', 'offload', 'bin', 'walnut-dev')

describe('a test run on a walnut-dev host', () => {
  it('is refused on the host itself, naming walnut-dev run', () => {
    expect(walnutDevHostProblem({}, HOME, has(hostBin))).toMatch(/walnut-dev run -- /)
    expect(walnutDevHostProblem({}, HOME, has(offloadBin))).toMatch(/walnut-dev run -- /)
  })

  it('goes on in its container (walnut-dev run sets WALNUT_DEV=1)', () => {
    expect(walnutDevHostProblem({ WALNUT_DEV: '1' }, HOME, has(hostBin))).toBeNull()
  })

  it('goes on on machines that are not walnut-dev hosts: CI, the Mac with only its queue dir, a new contributor', () => {
    expect(walnutDevHostProblem({ CI: 'true' }, '/home/runner', has())).toBeNull()
    expect(walnutDevHostProblem({}, '/Users/someone', has('/Users/someone/walnut-dev/mac-queue'))).toBeNull()
    expect(walnutDevHostProblem({}, HOME, has())).toBeNull()
  })

  it('is checked by the global setup every vitest config runs, before anything else starts', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, 'global-setup.ts'), 'utf8')
    const body = src.slice(src.indexOf('export async function setup()'))
    expect(body.indexOf('assertNotOnWalnutDevHost()')).toBeGreaterThan(0)
    expect(body.indexOf('assertNotOnWalnutDevHost()')).toBeLessThan(body.indexOf('assertNoMachineHold()'))
  })
})
