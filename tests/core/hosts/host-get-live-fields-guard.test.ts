/**
 * Every fact host_get reads off a host's link follows the host, not the hello it had (2026-12-16:
 * daemon.launcher said probation with the old good build 30 minutes after the host's launcher had
 * committed the new one, because the leader kept the hello's copy until the link happened to reconnect).
 *
 * host_get reads a link through VitalsConn (src/core/hosts/fleet.ts). Each member of it is one of:
 *   - process: fixed for one daemon process; a new process is a new socket, so a new hello says it;
 *   - pushed:  changes while the process runs; the daemon sends each change as the named event and
 *              the connection takes it in place (checked below in both files);
 *   - leader:  the leader's own (the link's state, its round trip, its own probe or update plan);
 *   - live:    asked of the host at read time.
 * A new member fails here until it is classified; a `process` claim for something that can change
 * while the process runs is the bug this guard is for: make it `pushed` and send it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

type Kind = { kind: 'process' | 'leader' | 'live'; why: string } | { kind: 'pushed'; event: string; why: string }

const MEMBERS: Record<string, Kind> = {
  connected: { kind: 'leader', why: 'the link\'s own state' },
  hasCapability: { kind: 'process', why: 'a daemon\'s capabilities are its build\'s' },
  send: { kind: 'live', why: 'the vitals and host.facts asks go to the host at read time' },
  roundTripMs: { kind: 'leader', why: 'measured by the link on every ping' },
  daemonVersion: { kind: 'process', why: 'the build the process runs' },
  daemonStartedAt: { kind: 'process', why: 'when the process started' },
  daemonStartup: { kind: 'process', why: 'how the process was started (service or on demand)' },
  daemonInstanceId: { kind: 'process', why: 'the process\'s own id' },
  helloMachineId: { kind: 'process', why: 'the machine\'s stable id' },
  remoteRuntime: { kind: 'process', why: 'what runs the process (binary, bun, node)' },
  bootStart: { kind: 'leader', why: 'the leader\'s own probe of the host\'s boot start (remote-boot-start.ts), with its checkedAt' },
  launcher: { kind: 'pushed', event: 'launcher-facts', why: 'the launcher commits, ends a probation, puts back and learns roles while the process runs' },
  serviceRoles: { kind: 'process', why: 'the roles the running file can take' },
  servesAs: { kind: 'process', why: 'what the process runs as (a host\'s one Walnut service or the daemon); this Walnut\'s side is the leader\'s own' },
  expectedDaemonBuild: { kind: 'leader', why: 'the build this server would put there' },
  daemonUpdateWait: { kind: 'leader', why: 'the leader\'s own update plan' },
}

/** The members of `interface VitalsConn { ... }` in fleet.ts. */
function vitalsConnMembers(): string[] {
  const src = read('src/core/hosts/fleet.ts')
  const start = src.indexOf('export interface VitalsConn {')
  expect(start, 'fleet.ts declares VitalsConn').toBeGreaterThan(-1)
  const body = src.slice(start, src.indexOf('\n}\n', start))
  // A member starts its line at the interface's indent, or follows another one's `; readonly` on the same line
  // (a field type's own members, like servesAs's serviceHome, are not the link's).
  const names = [...body.matchAll(/(?:^ {2}|; (?=readonly ))(?:readonly\s+)?([A-Za-z_]\w*)\??\s*[:(]/gm)].map((m) => m[1]!)
  return [...new Set(names)]
}

describe('host_get reads every host fact live', () => {
  it('every VitalsConn member is classified', () => {
    const members = vitalsConnMembers()
    expect(members.length).toBeGreaterThan(10)
    const unclassified = members.filter((m) => !(m in MEMBERS))
    expect(unclassified, 'classify each new VitalsConn member in MEMBERS (process, pushed, leader or live)').toEqual([])
    const gone = Object.keys(MEMBERS).filter((m) => !members.includes(m))
    expect(gone, 'drop the members VitalsConn no longer has').toEqual([])
  })

  it('host_get\'s daemon block reads only classified members of the link', () => {
    const src = read('src/core/hosts/fleet.ts')
    const at = src.indexOf('daemon: conn ? {')
    expect(at, 'assembleCard builds daemon from conn').toBeGreaterThan(-1)
    const block = src.slice(at, src.indexOf('} : null,', at))
    const used = [...new Set([...block.matchAll(/\bconn\.(\w+)/g)].map((m) => m[1]!))]
    expect(used).toContain('launcher')
    expect(used.filter((u) => !(u in MEMBERS))).toEqual([])
  })

  for (const [member, k] of Object.entries(MEMBERS)) {
    if (k.kind !== 'pushed') continue
    it(`${member}: the daemon sends ${k.event} from a watch of what hello says, and the connection takes it in place`, () => {
      const daemon = read('src/providers/daemon-standalone.ts')
      const conn = read('src/providers/daemon-connection.ts')
      expect(daemon).toContain(`sendEvent(client, '${k.event}'`)
      expect(conn).toContain(`event.ev === '${k.event}'`)
    })
  }

  it('launcher: the watch reads what hello says, sends what it reads, and starts before any socket is served', () => {
    const daemon = read('src/providers/daemon-standalone.ts')
    expect(daemon).toMatch(/launcher: launcherFactsNow\(\)/)
    expect(daemon).toMatch(/watchLauncherFacts\(\{ read: launcherFactsNow, send: tellLauncherFacts/)
    // Once the runtime holds its dir (after the existing-owner returns), before the handover and the adoption
    // that come before its port listens or its door opens.
    const start = daemon.indexOf('async function startDaemon(')
    const watch = daemon.indexOf('launcherFactsWatch = watchLauncherFacts', start)
    expect(watch).toBeGreaterThan(daemon.lastIndexOf("return { kind: 'existing'", daemon.indexOf('consumeDaemonServiceHandover({', start)))
    expect(watch).toBeLessThan(daemon.indexOf('consumeDaemonServiceHandover({', start))
    // Stopped with what an exit gives back.
    const release = daemon.slice(daemon.indexOf('function releaseWhatAnExitWould()'), daemon.indexOf('clearRuntimeTimers()', daemon.indexOf('function releaseWhatAnExitWould()')))
    expect(release).toContain('launcherFactsWatch?.stop()')
  })

  it('launcher: hello and the later event take the facts through one method', () => {
    const conn = read('src/providers/daemon-connection.ts')
    expect(conn.match(/this\._launcher = /g)).toHaveLength(1)
    expect(conn).toContain('this.takeLauncher(launcherFactsFrom(res.launcher))')
  })
})
