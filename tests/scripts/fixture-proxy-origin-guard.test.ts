/**
 * Every browser fixture server whose Vite page server proxies /api to a Walnut server restates
 * its own pages' Origin as the target's (web/dev-proxy-origin.ts restateOwnOrigin). The server
 * trusts a credential-less page only when the Origin is its own (src/web/middleware/local-trust.ts),
 * so a fixture without it answers every GET and refuses every POST "from another site":
 * plugin-connection-server.ts lost its Sign in that way, and the spec sat in the known failures.
 *
 * A fixture whose page is untrusted on purpose is listed with its reason.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../../tests/e2e/browser')

const UNTRUSTED_ON_PURPOSE: Record<string, string> = {
  // A page through a fake tunnel is a phone on another network: nothing about it is trusted.
  'replica-server.ts': 'the host replica behind a fake tunnel',
}

/** A Vite page server with a proxy to /api. */
export function proxiesApi(text: string): boolean {
  return /createServer(?:: createViteServer)?\b/.test(text) && /proxy:\s*\{[\s\S]*?['"]\/api['"]\s*:/.test(text)
}

describe('browser fixture proxies', () => {
  it('every fixture Vite proxy to /api restates its own Origin', () => {
    const files = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('-server.ts'))
    const proxies = files.filter((f) => proxiesApi(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(proxies).toEqual(expect.arrayContaining(['test-server.ts', 'plugin-connection-server.ts']))
    const missing = proxies.filter((f) => !UNTRUSTED_ON_PURPOSE[f] && !fs.readFileSync(path.join(DIR, f), 'utf8').includes('restateOwnOrigin('))
    expect(missing, "pass configure: (proxy) => restateOwnOrigin(proxy, apiTarget) on '/api' and '/ws'").toEqual([])
  })

  it('every exemption still names a fixture that proxies /api', () => {
    for (const f of Object.keys(UNTRUSTED_ON_PURPOSE)) expect(proxiesApi(fs.readFileSync(path.join(DIR, f), 'utf8')), f).toBe(true)
  })
})
