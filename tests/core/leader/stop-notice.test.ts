/**
 * A leader's server tells the hosts' daemons it stops only for a planned restart, and before any link
 * closes (src/core/leader/stop-notice.ts, src/web/server.ts stopServer; the daemon's side:
 * tests/providers/leader-restart-hold-twins-e2e.test.ts, the link's: leader-stop-notice-link.test.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { noticeHostsOfRestart } from '../../../src/core/leader/stop-notice.js'

const REPO = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')

async function run(o: { follower?: boolean; reason?: string; planned?: string; plannedFails?: boolean }) {
  let sent = 0
  const result = await noticeHostsOfRestart({
    follower: o.follower ?? false,
    reason: o.reason,
    plannedReason: async () => { if (o.plannedFails) throw new Error('unreadable'); return o.planned },
    notice: () => { sent++ },
  })
  return { result, sent }
}

describe('noticeHostsOfRestart: only a leader, only for a restart', () => {
  it('a deploy\'s or an update\'s marker, or the server\'s own self-update, sends the notice once', async () => {
    for (const planned of ['deploy', 'companion-update', 'app-update']) expect(await run({ reason: 'SIGTERM', planned }), planned).toEqual({ result: 'sent', sent: 1 })
    expect(await run({ reason: 'self-update' })).toEqual({ result: 'sent', sent: 1 })
  })
  it('a quit, a shutdown or a bare signal (no marker) sends nothing, so no host holds calls for a server not coming back', async () => {
    expect(await run({})).toEqual({ result: 'not_a_restart', sent: 0 })
    expect(await run({ reason: 'SIGTERM' })).toEqual({ result: 'not_a_restart', sent: 0 })
    expect(await run({ reason: 'SIGINT', planned: 'something-else' })).toEqual({ result: 'not_a_restart', sent: 0 })
    expect(await run({ reason: 'SIGTERM', plannedFails: true })).toEqual({ result: 'not_a_restart', sent: 0 })
  })
  it('a follower leads nothing: it never sends one, a restart or not', async () => {
    expect(await run({ follower: true, planned: 'deploy' })).toEqual({ result: 'follower', sent: 0 })
  })
})

describe('stopServer starts the notice at its entry', () => {
  const server = read('src/web/server.ts')
  const start = server.indexOf('export async function stopServer(')
  const body = server.slice(start, server.indexOf('\n}\n', start))
  const hs = server.indexOf('function startRestartNotice(')
  const helper = hs < 0 ? '' : server.slice(hs, server.indexOf('\n}\n', hs))

  it('right after markServerStopping, before its first await (so before any daemon link closes), never for a standby', () => {
    const notice = body.indexOf('startRestartNotice(')
    expect(helper).toContain('noticeHostsOfRestart(')
    expect(notice).toBeGreaterThan(body.indexOf('markServerStopping()'))
    expect(notice).toBeLessThan(body.search(/\n\s+await /))
    // The links close much later: disconnectAllDaemons runs from the session runner's teardown.
    expect(notice).toBeLessThan(body.indexOf("shutdownStep('session channel doors'"))
    expect(body.slice(body.lastIndexOf('if (', notice), notice)).toContain('!handedOverServer')
  })

  it('the notice goes out through the restart gate only: nothing else in src/ sends it', () => {
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (rel.endsWith('.ts') && read(rel).includes('noticeLeaderStoppingToAllHosts(')) callers.push(rel)
      }
    }
    walk('src')
    // Its definition, and the one call the gate makes from stopServer.
    expect(callers.sort()).toEqual(['src/providers/daemon-connection.ts', 'src/web/server.ts'])
    expect(helper).toContain('noticeLeaderStoppingToAllHosts()')
  })
})
