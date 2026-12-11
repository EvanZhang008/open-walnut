/**
 * caller-proof-v1 is one word, said on one condition, on every link a daemon advertises it on.
 *
 * A server keeps the `callerProof` on a relayed payload only from a link whose hello says
 * caller-proof-v1 (gateway-core.ts vouchedGatewayPayload). The daemon says it to the Mac in its
 * trusted hello (helloCapabilities) and to the cloud companion in its bridge hello
 * (BRIDGE_CAPABILITIES): the proof it writes rides both relays the same way. Pinned:
 *   - the string itself is written once in src, as CALLER_PROOF_CAPABILITY (a third link spelling
 *     it differently would be read by nobody);
 *   - each advert of it in the daemon's runtime says it exactly when the daemon can read the process
 *     on its gateway socket, and both known hellos carry it;
 *   - every hello the daemon sends takes its capability list from one of those two, so a new link
 *     either reuses one or is named here.
 * The behaviour on a real daemon: tests/providers/daemon-caller-proof-twins-e2e.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return tsFiles(p)
    return /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

const ADVERT = 'socketPeerPidReady() ? [CALLER_PROOF_CAPABILITY] : []'

describe('caller-proof-v1: one word on every link', () => {
  it('the string is written once in src, as CALLER_PROOF_CAPABILITY', () => {
    const hits = tsFiles(SRC).flatMap((f) => {
      const text = fs.readFileSync(f, 'utf8')
      return [...text.matchAll(/['"`]caller-proof-v1['"`]/g)].map(() => path.relative(ROOT, f))
    })
    expect(hits).toEqual(['src/providers/gateway-core.ts'])
    expect(fs.readFileSync(path.join(SRC, 'providers/gateway-core.ts'), 'utf8')).toContain("export const CALLER_PROOF_CAPABILITY = 'caller-proof-v1'")
  })

  it('every advert in the daemon says it when the socket reader is ready, on both the trusted and the bridge hello', () => {
    const runtime = daemonRuntimeText()
    const adverts = [...runtime.matchAll(/\[CALLER_PROOF_CAPABILITY\]/g)].map((m) => runtime.slice(Math.max(0, m.index! - 'socketPeerPidReady() ? '.length), m.index! + '[CALLER_PROOF_CAPABILITY] : []'.length))
    expect(adverts.length).toBeGreaterThanOrEqual(2)
    for (const a of adverts) expect(a).toBe(ADVERT)
    const trusted = runtime.slice(runtime.indexOf('function helloCapabilities(): string[] {'))
    expect(trusted.slice(0, trusted.indexOf('\n}\n'))).toContain(ADVERT)
    const bridgeLine = runtime.split('\n').find((l) => l.startsWith('const BRIDGE_CAPABILITIES = '))
    expect(bridgeLine, 'the bridge hello list').toBeDefined()
    expect(bridgeLine).toContain(ADVERT)
  })

  it('every hello the daemon sends takes its list from helloCapabilities or BRIDGE_CAPABILITIES', () => {
    const runtime = daemonRuntimeText()
    const values = [...runtime.matchAll(/\bcapabilities: ([^,\n}]+)/g)].map((m) => m[1]!.trim())
    expect(values.length).toBeGreaterThanOrEqual(3)
    for (const v of values) expect(['helloCapabilities()', '() => helloCapabilities()', 'BRIDGE_CAPABILITIES']).toContain(v)
  })
})
