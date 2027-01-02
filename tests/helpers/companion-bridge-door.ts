/**
 * The companion behind a door a test shuts for the primary's bridge alone: its journal, its copies and the link to
 * its machine go on, and so does the bridge of every other machine (each names itself by its own token).
 */
import net from 'node:net'
import type { ReplicaTokens } from './cloud-box-replica.js'

export interface CompanionBridgeDoor { port: number; cut(): void; mend(): void; stop(): void }

export async function startCompanionBridgeDoor(companionPort: number, tokens: Pick<ReplicaTokens, 'mac' | 'primaryMachine'>): Promise<CompanionBridgeDoor> {
  let shut = false
  const all = new Set<net.Socket>(), bridges = new Set<net.Socket>()
  const server = net.createServer((client) => {
    all.add(client)
    client.on('error', () => client.destroy())
    client.on('close', () => all.delete(client))
    client.once('data', (opening) => {
      const head = opening.toString('latin1')
      const bridge = /^GET \/bridge[ ?]/.test(head) && [tokens.mac, tokens.primaryMachine].some((t) => head.includes(t))
      if (bridge && shut) { client.destroy(); return }
      const up = net.connect(companionPort, '127.0.0.1')
      all.add(up)
      if (bridge) bridges.add(client)
      up.write(opening)
      client.pipe(up)
      up.pipe(client)
      const end = () => { client.destroy(); up.destroy(); all.delete(up); bridges.delete(client) }
      for (const s of [client, up]) { s.on('error', end); s.on('close', end) }
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    port: (server.address() as net.AddressInfo).port,
    cut() { shut = true; for (const s of bridges) s.destroy() },
    mend() { shut = false },
    stop() { server.close(); for (const s of all) s.destroy() },
  }
}
