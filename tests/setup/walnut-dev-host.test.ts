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

  // 2026-12-15: the host's /tmp still took Walnut test leftovers after the vitest check landed;
  // a Playwright run never reached it. Every config of either runner must, a new one included.
  const repo = path.join(import.meta.dirname, '..', '..')
  const configsIn = (dir: string, re: RegExp) =>
    fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).map((f) => path.join(dir, f)) : []

  it('is checked by every vitest config: it runs the global setup or merges a config that does', () => {
    const configs = configsIn(repo, /^vitest(\..+)?\.config\.ts$/)
    expect(configs.length).toBeGreaterThan(5)
    const missing = configs.filter((f) => {
      const src = fs.readFileSync(f, 'utf8')
      return !/global-setup/.test(src) && !/from '\.\/vitest(\.quick)?\.config(\.js)?'/.test(src)
    })
    expect(missing.map((f) => path.relative(repo, f))).toEqual([])
  })

  it('is checked by every Playwright config at load, before its gate leases a port', () => {
    const gate = fs.readFileSync(path.join(repo, 'tests', 'e2e', 'browser', 'pw-gate.ts'), 'utf8')
    const body = gate.slice(gate.indexOf('export function engageGate('))
    expect(body.indexOf('assertNotOnWalnutDevHost()')).toBeGreaterThan(0)
    expect(body.indexOf('assertNotOnWalnutDevHost()')).toBeLessThan(body.indexOf('acquireSync('))
    const scripts = path.join(repo, 'scripts')
    const configs = [
      path.join(repo, 'playwright.config.ts'),
      ...configsIn(path.join(repo, 'tests', 'e2e', 'browser'), /\.config\.ts$/),
      ...fs.readdirSync(scripts, { withFileTypes: true }).filter((d) => d.isDirectory())
        .flatMap((d) => configsIn(path.join(scripts, d.name), /^playwright\.config\.ts$/)),
    ]
    expect(configs.length).toBeGreaterThan(5)
    const missing = configs.filter((f) => {
      const src = fs.readFileSync(f, 'utf8')
      return !/engageGate\(/.test(src) && !/from '[./]*\/(\.\.\/)*playwright\.config(\.js)?'/.test(src)
    })
    expect(missing.map((f) => path.relative(repo, f))).toEqual([])
  })
})
