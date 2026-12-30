/**
 * Remote-host connection status.
 *
 * Two endpoints, both about ONE question: can this host be reached right now,
 * and if not, where is the connect and what should the user do?
 *   - GET  /api/hosts/status        hydrate (the live updates arrive as the
 *                                   `host:status` WS event, so nothing polls)
 *   - POST /api/hosts/:host/connect a deliberate human retry (connectHostNow,
 *                                   the same function as /api/sessions/host-retry)
 *   - POST /api/hosts/:host/check   Check again: re-run the readiness probe now
 *   - GET  /api/hosts/ssh-resolve   what `ssh -G` resolves for a name (Add host's empty fields)
 *   - GET  /api/hosts/sign-in-reminder-time   when to ask for a sign-in that runs out at a given time
 *
 * On a cloud replica there is no ssh and no daemon of our own: reachability is
 * whether that host's bridge is dialled in, and connecting is the primary's job.
 */

import { Router } from 'express'
import { randomBytes } from 'node:crypto'
import { CLOUD_MODE } from '../../constants.js'
import { hasCapability } from '../../core/capabilities.js'
import { getConfig } from '../../core/config-manager.js'
import { getConfigKept } from '../../core/config-kept.js'
import { isFollower, role } from '../../core/server-role.js'
import { buildHostStatus, listStatusHosts, podStatusHosts, type HostStatus } from '../../core/hosts/host-status.js'
import { checkHostNow, configHostDef, connectHostNow, hostStatusFrame } from '../../core/hosts/host-connect-action.js'
import type { DaemonConnectState } from '../../providers/daemon-connection.js'

export const hostsRouter = Router()

/** A replica never dials ssh, so every phase but connected/idle is meaningless there. */
async function cloudState(hostKey: string): Promise<DaemonConnectState> {
  const { bridgeForHost } = await import('../ws/bridge-registry.js')
  const connected = bridgeForHost(hostKey).connected
  return {
    host: hostKey,
    connected,
    phase: connected ? 'connected' : 'idle',
    phaseElapsedMs: 0,
    connectElapsedMs: 0,
  }
}

// GET /api/hosts/status — every host the folder picker would offer, with where
// its connect stands. Cheap and side-effect free: it NEVER starts a connect
// (a status read that dials would make the picker's own render an ssh storm).
hostsRouter.get('/status', async (_req, res, next) => {
  try {
    // Rows shown in the folder picker, kept between reads (config-kept.ts): it dials nothing.
    const config = await getConfigKept()
    // A pod's status too, marked `pod`: its session's dot reads it, the lists leave it out (useAllHostStatus).
    const entries = [...listStatusHosts(config), ...podStatusHosts(config)]
    const hosts: HostStatus[] = []

    if (CLOUD_MODE) {
      for (const { key, def } of entries) {
        hosts.push(buildHostStatus(key, def, await cloudState(key)))
      }
      res.json({ hosts })
      return
    }

    // Disabled hosts are absent (listStatusHosts); the fixture, the ephemeral
    // "off" answer and the warmup's credential clock all ride hostStatusFrame.
    for (const { key, def } of entries) hosts.push(hostStatusFrame(key, def))
    res.json({ hosts })
  } catch (err) {
    next(err)
  }
})

// GET /api/hosts/ssh-resolve?name=<host> — what `ssh -G` resolves for a name (its HostName,
// Port and User from ~/.ssh/config), for the empty Port and User fields of Add host
// (core/hosts/ssh-resolve.ts). Reads config only, never connects; 204 when there is no answer
// (no ssh here, a replica, a server under test, a name that is not one).
hostsRouter.get('/ssh-resolve', async (req, res, next) => {
  try {
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : ''
    const { realSshReachAllowed } = await import('../../lib/real-ssh-guard.js')
    // Any replica (the companion or a host server) answers nothing: hosts are dialled from the
    // leader, so this machine's ~/.ssh/config is not the one an added host will connect through.
    if (role() === 'replica' || !realSshReachAllowed()) { res.status(204).end(); return }
    const { isResolvableName, resolveSshName } = await import('../../core/hosts/ssh-resolve.js')
    if (!isResolvableName(name)) { res.status(400).json({ error: 'Not a host name ssh can resolve', code: 'bad_name' }); return }
    const r = await resolveSshName(name)
    if (!r) { res.status(204).end(); return }
    res.json(r)
  } catch (err) {
    next(err)
  }
})

// GET /api/hosts/sign-in-reminder-time?expires_at=<epoch ms>[&signed_at=<epoch ms>]: when to ask the user
// to renew what runs out then, by the rule of Walnut's own letter (core/hosts/cert-warning-time.ts), so a
// script's letter and Walnut's go out together. 204 on a replica: its clock is not in the user's time zone.
hostsRouter.get('/sign-in-reminder-time', async (req, res, next) => {
  try {
    if (isFollower()) { res.status(204).end(); return }
    // Above 1e11 (1973): a time in seconds is refused, never read as long past.
    const ms = (v: unknown) => (typeof v === 'string' && /^\d{1,16}$/.test(v) && Number(v) > 1e11 && Number(v) <= 8.64e15 - 864e5 ? Number(v) : undefined)
    const expiresAt = ms(req.query.expires_at)
    const signedAt = ms(req.query.signed_at)
    if (expiresAt === undefined || (req.query.signed_at !== undefined && signedAt === undefined)) {
      res.status(400).json({ error: 'expires_at (and signed_at, when known) must be a time in epoch milliseconds', code: 'bad_time' }); return
    }
    const { signInReminderAt } = await import('../../core/hosts/cert-warning-time.js')
    const at = signInReminderAt({ expiresAt, signedAt })
    res.json({ remind_at: at, remind_at_iso: new Date(at).toISOString(), due: Date.now() >= at })
  } catch (err) {
    next(err)
  }
})

// A live round trip over an already registered outbound bridge; never dials SSH.
hostsRouter.get('/:host/status', async (req, res, next) => {
  const host = String(req.params.host ?? '')
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(host)) {
    res.status(400).json({ error: 'Invalid host alias' })
    return
  }
  if (!hasCapability('bridge-door')) {
    res.status(409).json({ error: 'Outbound host status is served by the cloud companion' })
    return
  }
  try {
    const { bridgeForHost, bridgeRequest } = await import('../ws/bridge-registry.js')
    if (!bridgeForHost(host).connected) {
      res.status(503).json({ host, connected: false, code: 'bridge_offline' })
      return
    }
    const nonce = randomBytes(16).toString('hex')
    try {
      const reply = await bridgeRequest(host, 'ping', { nonce }, 5_000)
      if (reply.ok !== true || reply.pong !== true || reply.nonce !== nonce) {
        res.status(503).json({ host, connected: false, code: 'bridge_unconfirmed' })
        return
      }
      res.json({ host, connected: true, transport: 'outbound_bridge' })
    } catch {
      res.status(503).json({ host, connected: false, code: 'bridge_unavailable' })
    }
  } catch (err) {
    next(err)
  }
})

// POST /api/hosts/:host/connect — the human just fixed their VPN / ssh key.
// connectHostNow: enabled check, failure cache cleared, autofix reset, the
// reconnect backoff cancelled, then the dial (fire-and-forget: progress arrives
// as `host:status`). The reply is the CURRENT status. `{ agents: true }` is the
// Install / Update click on the coding agent's line: only it installs or updates one.
hostsRouter.post('/:host/connect', async (req, res, next) => {
  try {
    const host = typeof req.params.host === 'string' ? req.params.host.trim() : ''
    const r = await connectHostNow(host, { agents: req.body?.agents === true })
    res.status(r.httpStatus).json(r.body)
  } catch (err) {
    next(err)
  }
})

// POST /api/hosts/:host/found-answer {answer: 'yes'|'not_now'}: the person's answer to
// "Connect to it?" for a host found in ~/.ssh/config (core/hosts/found-hosts.ts). A yes
// makes it a normal host and dials it now; Not now keeps it listed and quiet.
hostsRouter.post('/:host/found-answer', async (req, res, next) => {
  try {
    const host = typeof req.params.host === 'string' ? req.params.host.trim() : ''
    const { answerFoundHost } = await import('../../core/hosts/found-hosts-store.js')
    const r = await answerFoundHost(host, (req.body as { answer?: unknown } | undefined)?.answer)
    if (!r.ok) {
      res.status(r.status).json({ error: r.error, code: r.code })
      return
    }
    const { emitSettingsConfigChanged } = await import('../../core/config-broadcast.js')
    emitSettingsConfigChanged(await getConfig())
    let status: HostStatus | undefined
    if (r.answer === 'yes') {
      // The dial starts now (progress arrives as host:status); a refusal (remote hosts
      // off on this server, say) leaves the yes written for the next start.
      const c = await connectHostNow(host)
      status = (c.body as { status?: HostStatus }).status
    }
    res.json({ ok: true, host, answer: r.answer, ...(status ? { status } : {}) })
  } catch (err) {
    next(err)
  }
})

// GET /api/hosts/:host/ssh-key: the key this machine's ssh signs in to the host with
// (core/hosts/ssh-key-of.ts), for first-run setup's walkthrough commands. Local only.
hostsRouter.get('/:host/ssh-key', async (req, res, next) => {
  try {
    const host = typeof req.params.host === 'string' ? req.params.host.trim() : ''
    // A replica's own ssh key is not the Mac's (the Mac answers this read while it is there).
    const { isFollower } = await import('../../core/server-role.js')
    if (isFollower() || !host) {
      res.json({ key: null })
      return
    }
    const { sshKeyOf } = await import('../../core/hosts/ssh-key-of.js')
    res.json({ key: await sshKeyOf(host) })
  } catch (err) {
    next(err)
  }
})

// POST /api/hosts/:host/check: Check again. The primary re-runs the host's
// readiness probe (force) and answers with the fresh frame; a replica relays it
// to the primary ('server.host-readiness-refresh') and the result comes back as
// the primary's normal status push.
hostsRouter.post('/:host/check', async (req, res, next) => {
  try {
    const host = typeof req.params.host === 'string' ? req.params.host.trim() : ''
    if (!host || host === '__local__') {
      res.status(400).json({ error: 'host is required' })
      return
    }
    if (CLOUD_MODE) {
      const { callPrimaryControl } = await import('./v1-control-relay.js')
      const r = await callPrimaryControl('server.host-readiness-refresh', '__server__', { host }, CHECK_RELAY_TIMEOUT_MS)
      if (r.ok) res.json({ ok: true, ...(r.result.status ? { status: r.result.status } : {}) })
      else res.status(503).json({ error: r.failure.message, code: 'check_failed' })
      return
    }
    const def = await configHostDef(host)
    if (!def || def.enabled === false) {
      res.status(404).json({ error: 'unknown host' })
      return
    }
    await checkHostNow(host, { force: true, deadlineMs: CHECK_DEADLINE_MS })
    res.json({ ok: true, status: hostStatusFrame(host, def) })
  } catch (err) {
    next(err)
  }
})

/** The UI's "Check again" waits 15s; the probe caps itself at 14s. */
const CHECK_DEADLINE_MS = 15_000
/** The relay hop to the primary, with the probe inside it. */
export const CHECK_RELAY_TIMEOUT_MS = 20_000
