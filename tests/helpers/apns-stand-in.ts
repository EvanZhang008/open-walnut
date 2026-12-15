/**
 * A stand-in for Apple's push service on localhost, for the real APNs sender (src/core/push/apns.ts
 * reads WALNUT_APNS_ORIGIN under vitest only). It records every push it is sent and answers 200,
 * or 410 Unregistered for a token in `dead`. `start` writes a P-256 key made here and points the
 * WALNUT_APNS_* variables at it and at this server; `close` puts them back. No real key, no Apple.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http2 from 'node:http2'
import os from 'node:os'
import path from 'node:path'

export interface ApplePush { path: string; headers: http2.IncomingHttpHeaders; body: Record<string, any> }

export interface AppleStandIn {
  seen: ApplePush[]
  /** Tokens answered 410 Unregistered. */
  dead: Set<string>
  /** The variables `start` set, with what they were before. */
  env: Record<string, string>
  close(): Promise<void>
}

export async function startAppleStandIn(): Promise<AppleStandIn> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-stand-in-'))
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const keyPath = path.join(dir, 'AuthKey_TEST.p8')
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const seen: ApplePush[] = []
  const dead = new Set<string>()
  const server = http2.createServer()
  server.on('stream', (stream, headers) => {
    let raw = ''
    stream.setEncoding('utf8')
    stream.on('data', (c: string) => { raw += c })
    stream.on('end', () => {
      const p = String(headers[':path'])
      seen.push({ path: p, headers, body: JSON.parse(raw) as Record<string, any> })
      const gone = [...dead].some((t) => p.endsWith(t))
      stream.respond({ ':status': gone ? 410 : 200, 'content-type': 'application/json' })
      stream.end(gone ? JSON.stringify({ reason: 'Unregistered' }) : '')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  const env = {
    WALNUT_APNS_ORIGIN: `http://127.0.0.1:${port}`,
    WALNUT_APNS_KEY_ID: 'KEYID12345', WALNUT_APNS_TEAM_ID: 'TEAMID1234', WALNUT_APNS_KEY_PATH: keyPath,
  }
  const before: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) { before[k] = process.env[k]; process.env[k] = v }
  return {
    seen, dead, env,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()))
      for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
