/**
 * The host network, from the Mac's Settings > Remote Hosts (core/net/net-mac.ts,
 * docs/reference/host-network.md):
 *
 *   GET    /api/hosts/net                 on or off, this Mac's id, each machine and its path now
 *   POST   /api/hosts/net/invites {name?} a link a new machine runs to join (10 minutes, one use)
 *   GET    /api/hosts/net/invites/:id     waiting | joined | expired | cancelled
 *   DELETE /api/hosts/net/invites/:id     call a link back before a machine used it
 *   POST   /api/hosts/net/sync {enable?}  read the list again (the companion's, or this Mac's);
 *                                         `enable: true` turns the network on first and says why not
 *   PUT    /api/hosts/net/relay {relay}   own | public | none: how machines reach each other
 *   DELETE /api/hosts/net/machines/:host  take a machine out
 *
 * Every route answers within its deadline: the companion and the daemon are both
 * a network hop away, and a pinned response starves the browser's connection pool.
 */
import { Router, type Request, type Response } from 'express'
import { sendOwnAnswer } from '../middleware/coded-refusal-answer.js'
import { NetError, netState, relayNow, removeMachine, setRelay, syncNet } from '../../core/net/net-mac.js'
import { cancelInvite, inviteStatus, makeInvite } from '../../core/net/net-invites.js'
import { joinedTwins } from '../../core/hosts/joined-twins.js'
import { isPodRow } from '../../core/pods/rows.js'
import { netEndpointDialled } from '../../providers/service-set-leader.js'
import { netLinkUp } from '../../core/net/net-link-up.js'

export const hostsNetRouter = Router()

const STATUS_DEADLINE_MS = 6_000
const WRITE_DEADLINE_MS = 60_000

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new NetError(504, 'timeout', 'The host network did not answer in time; try again.')), ms) }),
  ])
}

function sendError(req: Request, res: Response, err: unknown): void {
  if (err instanceof NetError) { res.status(err.status).json({ error: err.message, code: err.code }); return }
  if (sendOwnAnswer(req, res, err)) return
  res.status(500).json({ error: (err as Error).message ?? String(err), code: 'failed' })
}

interface PeerLink { path?: string; rttMs?: number | null }

/** What this Mac's walnut-net says of each machine now (empty when it is off or slow). */
async function peerLinks(): Promise<Map<string, PeerLink & { connected: boolean }>> {
  const out = new Map<string, PeerLink & { connected: boolean }>()
  try {
    const { link } = await import('../../core/hosts/link.js')
    const local = await link('__local__')
    if (!local.hasCapability('net-v1')) return out
    const s = await local.send('net.status', {}, STATUS_DEADLINE_MS - 1_000) as { node?: { peers?: Array<{ id: string; link?: PeerLink }> } | null }
    for (const p of s.node?.peers ?? []) out.set(p.id, { ...(p.link ?? {}), connected: netLinkUp(p.link) })
  } catch { /* shown as unknown */ }
  return out
}

hostsNetRouter.get('/', async (req, res) => {
  try {
    const state = netState()
    const [{ getConfig }, links, now] = await Promise.all([
      import('../../core/config-manager.js'), within(STATUS_DEADLINE_MS, peerLinks()).catch(() => new Map()),
      within(STATUS_DEADLINE_MS, relayNow()).catch(() => ({ companion: state.companion, relay: state.relay })),
    ])
    const config = await getConfig()
    const hosts = config.hosts ?? {}
    const netHosts = Object.entries(hosts).filter(([, h]) => h.transport === 'net' && typeof h.endpoint === 'string' && !isPodRow(h))
    // A host this Walnut moved into its own service set there is reached at the set's walnut-net.
    const dialled = new Map(await within(STATUS_DEADLINE_MS, Promise.all(netHosts.map(async ([name, h]) =>
      [name, await netEndpointDialled(name, h.endpoint as string)] as const))).catch(() => []))
    const machines = netHosts
      .map(([name, h]) => {
        const member = state.members.find((m) => m.id === h.endpoint)
        const l = links.get(dialled.get(name) ?? h.endpoint as string)
        return {
          host: name, endpoint: h.endpoint, enabled: h.enabled !== false,
          ...(member?.platform ? { platform: member.platform } : {}),
          ...(member?.addedAt ? { addedAt: member.addedAt } : {}),
          path: l ? (l.connected ? l.path : 'none') : 'unknown',
          ...(typeof l?.rttMs === 'number' ? { rttMs: l.rttMs } : {}),
        }
      })
    res.json({
      enabled: state.enabled, macId: state.macId, companion: now.companion, relay: now.relay, relays: state.relays,
      syncedAt: state.syncedAt, error: state.error, machines,
      // Rows found in ~/.ssh/config that are one of these machines: the list shows them once.
      twins: Object.fromEntries(joinedTwins(hosts, config.net).map((t) => [t.alias, t.joined])),
    })
  } catch (err) {
    sendError(req, res, err)
  }
})

hostsNetRouter.post('/invites', async (req, res) => {
  try {
    res.status(201).json(await within(WRITE_DEADLINE_MS, makeInvite({ name: (req.body ?? {}).name })))
  } catch (err) {
    sendError(req, res, err)
  }
})

hostsNetRouter.get('/invites/:id', (req, res) => {
  const inv = inviteStatus(String(req.params.id))
  if (!inv) { res.status(404).json({ error: 'No such invite (a restart forgets them; make a new one)', code: 'unknown_invite' }); return }
  res.json(inv)
})

hostsNetRouter.delete('/invites/:id', async (req, res) => {
  try {
    res.json(await within(WRITE_DEADLINE_MS, cancelInvite(String(req.params.id))))
  } catch (err) {
    sendError(req, res, err)
  }
})

hostsNetRouter.post('/sync', async (req, res) => {
  try {
    const enable = (req.body ?? {}).enable === true
    const adopt = (req.body ?? {}).adopt
    if (adopt !== undefined && (!Array.isArray(adopt) || adopt.length > 8 || adopt.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(name)))) {
      res.status(400).json({ error: 'adopt must name at most eight existing host aliases', code: 'bad_adopt' }); return
    }
    // Reuses the existing sync door: only hosts already on the member list may move.
    const state = await within(WRITE_DEADLINE_MS, syncNet({ enable, ...(adopt ? { adopt } : {}) }))
    // Turning it on that did not work is a refusal, not a state to read.
    if ((enable || adopt?.length) && state.error) { res.status(502).json({ error: state.error, code: 'net_unavailable' }); return }
    res.json(state)
  } catch (err) {
    sendError(req, res, err)
  }
})

hostsNetRouter.put('/relay', async (req, res) => {
  try {
    // Not while a leader switch running from this home needs a host (routes/switch-host-guard.ts).
    const cut = await (await import('./switch-host-guard.js')).relayChangeRefusal()
    if (cut) { res.status(409).json(cut); return }
    res.json(await within(WRITE_DEADLINE_MS, setRelay((req.body ?? {}).relay)))
  } catch (err) {
    sendError(req, res, err)
  }
})

hostsNetRouter.delete('/machines/:host', async (req, res) => {
  try {
    // Not while a leader switch running from this home needs the machine, nor while it holds the standby copy
    // (routes/switch-host-guard.ts).
    const guard = await import('./switch-host-guard.js')
    const cut = await guard.hostCutRefusal(String(req.params.host)) ?? await guard.ownHostRowRemovalRefusal(String(req.params.host))
    if (cut) { res.status(409).json(cut); return }
    res.json(await within(WRITE_DEADLINE_MS, removeMachine(String(req.params.host))))
  } catch (err) {
    sendError(req, res, err)
  }
})
