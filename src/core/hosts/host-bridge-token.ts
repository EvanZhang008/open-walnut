/**
 * Rotate one host's cloud bridge machine token (`host_bridge_token_rotate`, POST
 * /api/v1/hosts/:host/bridge-token/rotate): the companion forgets the old `bridge-<alias>` token
 * and this Walnut mints a new one, which it pushes only to its own links to that host's daemon.
 * A daemon that is not ours but holds a copy of the old token (2026-11-29: another person's
 * Walnut service on a shared machine kept our bridge config, and the two daemons took the bridge
 * from each other every 1.5 s) is then refused (401) at its next dial and backs off; nothing runs
 * on that machine.
 *
 * Not a ban: the host stays allowed (revoked-hosts.ts), its door key and every other name's token
 * are untouched. The credential step itself is integrations/cloud-bridge-config.ts
 * rotateBridgeToken, which shares the one revoke step with the ban's token delete.
 *
 * Who may ask: a session or a person alike (the token is one Walnut issued; no process on the
 * host is touched, so no host_exec grant), recorded as `by`. Refused: a host not in this Walnut's
 * config, this Mac's own and the cloud box's names, and a revoked host (allow it first). The answer
 * comes within the caller's deadline (at most ROTATE_ANSWER_MS): a companion that is slow to
 * answer gets `phase: "running"`, and the rotation finishes by itself; a call while it runs, or
 * within REPEAT_MS of its end, gets that rotation's answer instead of starting another.
 */
import { HostExecError } from './host-exec.js'
import { hostRevokedNow } from '../session-channel/revoked-hosts.js'
import { ambientAnswerBy } from '../../lib/answer-by.js'
import { log } from '../../logging/index.js'
import { thisMachine } from '../own-machine.js'

const LOCAL = '__local__'
/** The longest the route holds its answer (a session on another host gives up at 20 s, answer-by.ts). */
const ROTATE_ANSWER_MS = 15_000
/** A rotation's answer is given again to a call this soon after it ended. */
const REPEAT_MS = 60_000

let answerMs = ROTATE_ANSWER_MS
/** Tests: a shorter hold. Null restores it. */
export function _setRotateAnswerMsForTesting(ms: number | null): void { answerMs = ms ?? ROTATE_ANSWER_MS }

type Answer = Record<string, unknown>
const running = new Map<string, Promise<Answer>>()
const recent = new Map<string, { at: number; answer: Answer }>()
/** Tests: forget the rotations of this process. */
export function _resetRotationsForTesting(): void { running.clear(); recent.clear() }

export async function rotateHostBridgeToken(raw: string, by: string): Promise<Answer> {
  const host = raw.trim() === 'local' ? LOCAL : raw.trim()
  if (host.startsWith('__')) {
    throw new HostExecError(`${host} goes by this Walnut's own machine token, the companion's proof that it belongs to ${thisMachine()}: it is not rotated this way (re-pair the companion instead).`, 409, 'own_credential')
  }
  const { getConfig } = await import('../config-manager.js')
  if (!Object.hasOwn((await getConfig()).hosts ?? {}, host)) throw new HostExecError(`Unknown host: ${host} (host_list names them)`, 404, 'unknown_host')
  if (hostRevokedNow(host)) throw new HostExecError(`${host} is revoked: it is handed no machine token. Allow it first (POST /api/host-doors/${host}/allow).`, 409, 'host_revoked')
  // The daemon's bridge goes by one name for all its aliases (DaemonConnection.daemonNames): that name's token is the one it dials with.
  const daemons = await import('../../providers/daemon-connection.js')
  const keeper = await daemons.bridgeNameOf(host).catch(() => null)
  if (!keeper) {
    throw new HostExecError(`Walnut cannot tell which name ${host}'s Walnut server dials the bridge under: its link is down and no earlier link or record says. Nothing was changed; connect the host and ask again.`, 409, 'bridge_name_unknown')
  }
  if (hostRevokedNow(keeper)) throw new HostExecError(`${keeper} is revoked: it is handed no machine token. Allow it first (POST /api/host-doors/${keeper}/allow).`, 409, 'host_revoked')
  const last = recent.get(keeper)
  if (last && Date.now() - last.at < REPEAT_MS) return { ...last.answer, repeated: true, endedAt: last.at }
  let work = running.get(keeper)
  if (!work) {
    work = rotateAndPush(host, keeper, by, daemons.pushBridgeConfigToHost).finally(() => running.delete(keeper))
    running.set(keeper, work)
  }
  return answerWithin(work, host, keeper)
}

async function rotateAndPush(host: string, keeper: string, by: string, push: (h: string) => Promise<string[]>): Promise<Answer> {
  const { rotateBridgeToken } = await import('../../integrations/cloud-bridge-config.js')
  const r = await rotateBridgeToken(keeper)
  const base = { host, ...(keeper !== host ? { bridgeAlias: keeper } : {}), deviceName: r.deviceName, by }
  if (r.outcome === 'refused') {
    log.session.warn('bridge: a machine token rotation was refused; nothing changed', { host, bridgeAlias: keeper, by, code: r.code, error: r.error })
    throw new HostExecError(r.error, r.status, r.code, base)
  }
  // Rotated or revoked only: every link to the daemon gets the config now. A push whose mint fails
  // (revoked only) is tried again by the link's own retry, at 10 to 80 s, then its 5-minute tick.
  const links = await push(keeper).catch((): string[] => [])
  const answer: Answer = r.outcome === 'rotated'
    ? { ...base, phase: 'rotated', links, message: links.length
        ? `The old token is revoked at the companion and a new one went to ${links.length} link(s) of this Walnut; any other Walnut server still dialing with the old one is refused (401).`
        : 'The old token is revoked at the companion and a new one is minted; no link to that host is up now, so it gets the new one when it connects.' }
    : { ...base, phase: 'revoked_only', links, message: `The old token is revoked, but no new one could be minted (${r.why}). The host has no bridge until one is: every bridge push of the host mints again (in 10 to 80 s, then every 5 minutes).` }
  log.session.info('bridge: machine token rotation', { host, bridgeAlias: keeper, by, phase: answer.phase, links })
  recent.set(keeper, { at: Date.now(), answer })
  return answer
}

/** The rotation's answer, or `running` once the caller's deadline is near (the rotation goes on). */
async function answerWithin(work: Promise<Answer>, host: string, keeper: string): Promise<Answer> {
  const by = ambientAnswerBy()
  const ms = Math.max(1_000, Math.min(answerMs, by ? by - Date.now() - 1_000 : answerMs))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<Answer>((resolve) => {
    timer = setTimeout(() => resolve({
      host, ...(keeper !== host ? { bridgeAlias: keeper } : {}), phase: 'running',
      message: 'The companion is slow to answer; the rotation goes on by itself. Ask again in a minute for its answer (a call meanwhile does not start another).',
    }), ms)
  })
  try { return await Promise.race([work, late]) } finally { clearTimeout(timer) }
}
