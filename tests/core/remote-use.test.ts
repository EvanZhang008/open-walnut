import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { REMOTE_USE_EVERY_MS, _settleRemoteUseForTesting, isRemoteUse, noteRemoteUse, remoteUseFile } from '../../src/core/remote-use.js'
import { sendClientOf } from '../../src/core/sessions/sent-from.js'
import { requestOrigin } from '../../src/web/middleware/request-origin.js'

const homes: string[] = []
afterEach(async () => { await _settleRemoteUseForTesting(); for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true }) })
function home(): string { const h = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-use-')); homes.push(h); return h }

describe('use from a phone or a remote page', () => {
  it('counts every phone call and what a click or a key makes a remote page send, and no other program', () => {
    expect(isRemoteUse('remote-http', 'iphone', 'GET', '/v1/tasks/t1/threads')).toBe(true)
    expect(isRemoteUse('remote-http', 'web', 'PATCH', '/tasks/t1')).toBe(true)
    expect(isRemoteUse('remote-http', 'web', 'POST', '/time/heartbeats')).toBe(true)
    // An open page nobody is at.
    expect(isRemoteUse('remote-http', 'web', 'GET', '/v1/browser/status')).toBe(false)
    expect(isRemoteUse('remote-http', 'web', 'POST', '/files/exists')).toBe(false)
    // This machine, another host's agent.
    expect(isRemoteUse('__local__', 'web', 'PATCH', '/tasks/t1')).toBe(false)
    expect(isRemoteUse('host:box', 'iphone', 'POST', '/v1/tasks')).toBe(false)
  })

  it('a browser extension that polls all day is nobody', () => {
    // The request as the extension on the server's own machine sends it: loopback, its own Origin.
    const req = { socket: { remoteAddress: '127.0.0.1', localPort: 3456 }, headers: { host: '127.0.0.1:3456', origin: 'chrome-extension://abcdefgh', 'x-walnut-caller': 'browser-extension', 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/159.0.0.0 Safari/537.36' } }
    expect(requestOrigin(req)).toBe('remote-http')
    expect(isRemoteUse(requestOrigin(req), sendClientOf(req.headers), 'POST', '/v1/browser/poll')).toBe(false)
  })

  it('writes the time of the last call, at most once in 5 s', async () => {
    const h = home()
    const t = 1_800_000_000_000
    noteRemoteUse('remote-http', 'iphone', 'GET', '/v1/tasks', h, t)
    noteRemoteUse('remote-http', 'iphone', 'GET', '/v1/tasks', h, t + REMOTE_USE_EVERY_MS - 1)
    await _settleRemoteUseForTesting()
    expect(fs.readFileSync(remoteUseFile(h), 'utf8')).toBe('1800000000\n')
    noteRemoteUse('remote-http', 'iphone', 'GET', '/v1/tasks', h, t + REMOTE_USE_EVERY_MS)
    noteRemoteUse('__local__', 'iphone', 'POST', '/v1/tasks', h, t + 60_000)
    await _settleRemoteUseForTesting()
    expect(fs.readFileSync(remoteUseFile(h), 'utf8')).toBe('1800000005\n')
  })
})
