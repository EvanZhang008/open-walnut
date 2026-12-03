/**
 * WALNUT_REHEARSAL_WITNESS_LINKS={"<host>": <port>, ...}: a rehearsal server's links to those hosts' services
 * (way c, as the leader's daemon link is): each a leader door on a loopback port that serves the
 * host's witness route (tests/helpers/witness-machines.ts), one HTTP request per connection as on a
 * relayed stream. Only the machine whose env names it has the link; nothing in production sets it.
 * Like the daemon link it stands for, it opens only once this server has led (runtime.ts everLed): a
 * server that waits for its first lead reaches no host over it. As that link's gate is the runtime's own (runtime.ts
 * daemonLink), it stays open while the runtime stops (boot.ts clears the current permit first): a stand-down's release,
 * sent inside stop(), still reaches the host. Shared by rehearsal-server.ts and machine-server.ts.
 */
import fs from 'node:fs'

export async function linkRehearsalWitnesses(): Promise<void> {
  const links = process.env.WALNUT_REHEARSAL_WITNESS_LINKS
  if (!links) return
  const ports = JSON.parse(links) as Record<string, number>
  const [{ addWitnessReach }, { requestOver }, net, { currentLeaderPermit }] = await Promise.all([
    import('../../src/core/leader/switch/witness-transport.js'), import('../../src/core/host-server/request-over.js'), import('node:net'),
    import('../../src/core/leader/switch/boot.js'),
  ])
  let last: ReturnType<typeof currentLeaderPermit> = null
  addWitnessReach((host, urlPath, body, timeoutMs) => {
    const port = ports[host]
    const p = currentLeaderPermit() ?? last
    last = p
    if (!port || !p || p.trial || !p.runtime.hasLed()) return null
    return new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1')
      sock.on('error', reject)
      requestOver(sock, 'POST', urlPath, Buffer.from(JSON.stringify(body)), timeoutMs)
        .then(async (res) => resolve({ status: res.status, body: await res.json().catch(() => null) }), reject)
    })
  })
}

/**
 * WALNUT_REHEARSAL_WITNESS_ROUTE_CUT=<file>: while the file there names a host (a JSON array of machine ids), this server's
 * calls to that host's witness route get no answer, over every link it holds to it: a registered reach (the rehearsal's
 * way c link, a host-dialed door) and the leader server's daemon link alike. The daemon link itself stays up, so what else
 * rides it (the standby copy, the sessions) goes on: a witness that is down for the leader while its machine's daemon is
 * not (the 'link' way, witness-transport.ts waysOf, answered by a host replica on that daemon after the machine led once).
 * Registered before every other reach, so a cut host reaches nothing by any later one. The call hangs, as one over a link
 * that holds its connection does, until the transport's own timeout abandons it. Nothing in production sets it.
 */
export function witnessRouteCut(file: string | undefined, host: string): boolean {
  if (!file) return false
  try {
    const hosts = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return Array.isArray(hosts) && hosts.includes(host)
  } catch {
    return false
  }
}

export async function cutRehearsalWitnessRoutes(): Promise<void> {
  const file = process.env.WALNUT_REHEARSAL_WITNESS_ROUTE_CUT
  if (!file) return
  const { addWitnessReach } = await import('../../src/core/leader/switch/witness-transport.js')
  addWitnessReach((host) => (witnessRouteCut(file, host) ? new Promise<never>(() => {}) : null))
}
