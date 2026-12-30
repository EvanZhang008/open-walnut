/**
 * The two ways the leader's side (leader-side.ts) reaches a host's server, and what each carries:
 *
 *   leader-dialed  the leader opens a stream through the host's daemon link (`openStream('follower',
 *                  ...)`): the channel is a WebSocket on one stream (`session-channel`), each host
 *                  call one HTTP request on a stream of its own (`session-call`)
 *   host-dialed    the host opened a socket into the leader's door (host-door.ts) and both proved
 *                  who they are: the channel's frames and the host calls ride that one socket, the
 *                  calls as `door` call/reply frames the host answers from the same route table
 *                  (host-routes.ts call)
 *
 * SESSION_LINK_KINDS names them for the connection-kind matrix
 * (tests/core/hosts/every-feature-every-connection.test.ts).
 */
import type { Duplex } from 'node:stream'
import { HOST_CHANNEL_PATH, HOST_SESSIONS_PATH } from './host-api.js'
import { READS_ROWS_PARTS } from './channel.js'
import { markLinkFailure } from '../../providers/link-failure.js'
import { noteWireText } from '../observability/wire-text.js'
import { gunzipCapped } from '../../lib/gunzip-capped.js'

export const SESSION_LINK_KINDS = ['leader-dialed', 'host-dialed'] as const
export type SessionLinkKind = typeof SESSION_LINK_KINDS[number]

/** A text link: a WebSocket in production, anything that carries whole frames in tests. */
export interface ChannelSocket {
  send(text: string): void
  close(why?: string): void
  /** Each text frame; `parsed`: its JSON, when the socket parsed it already (host-door.ts), so it is not parsed twice. */
  onMessage(fn: (text: string, parsed?: unknown) => void): void
  onClose(fn: () => void): void
  /** Which side opened it (leader-dialed when absent). */
  kind?: SessionLinkKind
  /**
   * A host-dialed socket: one HTTP-shaped request to the host's routes, as frames on this socket.
   * Throws HostRequestNotSent when the frame could not be sent (the socket is gone).
   */
  call?(method: string, route: string, body: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }>
}

export interface HostCallAnswer { ok: boolean; value?: unknown; error?: string; why?: string; [k: string]: unknown }

/**
 * A request that never left this server (no stream to the host): the host cannot have taken it.
 * One exception, a read sent with its stream's open (`session-read`, requestOverStream): its
 * stream ended before the accept came, which nearly always means the host's server never had it
 * (a refusal drops it at the host's process manager), but an accept lost with the link, or later
 * than the open's time, leaves a read the host did answer. So only what may be asked again goes
 * that way (isSessionRead), and nothing else ever reads "not sent" for a request that was.
 * Always a `no-link` link failure (providers/link-failure.ts), wherever it is made, so a reader, the
 * request bound and the app's error handler answer it as the host away, never as a route's own 5xx
 * (2026-12-09: made untagged here, a history read of clouddev whose stream open timed out answered 502).
 */
export class HostRequestNotSent extends Error {
  readonly notSent = true
  constructor(hostKey: string, cause: unknown) {
    super(`the request did not reach the host ${hostKey}: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'HostRequestNotSent'
    markLinkFailure(this, 'no-link')
  }
}

/** Did this error come from a request that never left this server? */
export function requestNotSent(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { notSent?: unknown }).notSent === true
}

/**
 * The level of a line that says a try toward a host failed and goes again by itself (a retry clock,
 * the host's next link). A request that never left (requestNotSent: no link to the host) is the
 * link's outage, which the host's link record already tells, and the try waits for the link: info,
 * not a warn per try. 2026-11-28, the log.spike alarm: a Mac in clamshell sleep dark-woke every 10
 * to 17 minutes, each retry timer fired before the link to its host came back, and every try of
 * every waiting session warned (30 an hour). A try that left and got no answer may have reached
 * the host: still a warn. Ratchet: tests/core/session-channel/host-try-log-level.test.ts.
 */
export function hostTryLevel(err: unknown): 'info' | 'warn' {
  return requestNotSent(err) ? 'info' : 'warn'
}

/** A host's answer as a call's answer: its JSON, or an error naming the status. */
export function answerOf(status: number, text: string): HostCallAnswer {
  let answer: HostCallAnswer
  try { answer = JSON.parse(text) as HostCallAnswer } catch { answer = { ok: false, error: `HTTP ${status}: ${text.slice(0, 200)}` } }
  if (!answer || typeof answer !== 'object') answer = { ok: false, error: `HTTP ${status}` }
  return answer
}

/** The channel's link to `hostKey`, leader-dialed: a WebSocket over a stream through the host's daemon. */
export async function dialOverStream(openStream: (hostKey: string, purpose: string) => Promise<Duplex>, hostKey: string): Promise<ChannelSocket> {
  const stream = await openStream(hostKey, 'session-channel')
  const { WebSocket } = await import('#ws')
  // `reads`: what this leader reads, said before its hello, so a host that holds off older leaders
  // (rows over the cap, channel.ts) takes this one at once.
  const ws = new WebSocket(`ws://host-server${HOST_CHANNEL_PATH}?reads=${READS_ROWS_PARTS}`, { createConnection: () => stream } as never)
  // The host speaks first (its hello), possibly in the same read as the upgrade's answer: frames
  // are held from the start until the channel takes them, and so is a close.
  const held: string[] = []
  let onText: ((text: string) => void) | null = null
  let closed = false
  let onGone: (() => void) | null = null
  ws.on('message', (data) => { const text = String(data); if (onText) onText(text); else held.push(text) })
  ws.on('close', () => { closed = true; onGone?.() })
  ws.on('error', () => { /* a close follows */ })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
    ws.once('unexpected-response', (_req: unknown, res: { statusCode?: number }) => reject(new Error(`the host refused the session channel (HTTP ${res.statusCode ?? '?'})`)))
    ws.once('close', () => reject(new Error('the host closed the session channel before it opened')))
  })
  return {
    kind: 'leader-dialed',
    send: (text) => ws.send(text),
    close: (why) => { try { ws.close(1000, (why ?? '').slice(0, 100)) } catch { ws.terminate() } },
    onMessage: (fn) => { onText = fn; for (const text of held.splice(0)) fn(text) },
    onClose: (fn) => { onGone = fn; if (closed) fn() },
  }
}

/**
 * A read of a session on its host (the history target of sessions/call, host-calls.ts): asked again
 * whatever became of it, so its request goes with its stream's open (`session-read`).
 */
export function isSessionRead(route: string, body: unknown): boolean {
  return route.split('?')[0] === `${HOST_SESSIONS_PATH}/call` && (body as { target?: unknown } | null)?.target === 'history'
}

/**
 * `err`, a request the host took and never answered, tagged as the link failure it is when it was a read:
 * its link went (the host's server was replaced under it), or it said nothing in time. 2026-12-30: untagged,
 * such a read counted as failed for itself, so an engine switch was not told to ask again. A write stays
 * untagged: whether the host did it is not known, and nothing may take it for one to repeat.
 */
export function readLinkFailure(route: string, body: unknown, err: unknown, silent: boolean): unknown {
  return isSessionRead(route, body) ? markLinkFailure(err, silent ? 'no-answer' : 'lost') : err
}

/**
 * One POST to the host's server on a stream of its own: `session-call`, written once the host's
 * server accepted the stream, or `session-read` for a read, written with the open where the
 * host's daemon holds it until the accept (lib/link-stream.ts earlyData): one round trip, not two.
 */
export async function requestOverStream(openStream: (hostKey: string, purpose: string) => Promise<Duplex>, hostKey: string, route: string, body: unknown, timeoutMs: number): Promise<HostCallAnswer> {
  // Loaded before the open: nothing is awaited between a stream written with its open and its request.
  const [{ requestOver, endedByBound }, { streamOpenFailure }] = await Promise.all([import('../host-server/request-over.js'), import('../../lib/link-stream.js')])
  let stream: Duplex
  // No stream: nothing reached the host (not connected, the stream refused). The caller knows the
  // host never saw it, unlike a request sent whose answer was lost.
  try { stream = await openStream(hostKey, isSessionRead(route, body) ? 'session-read' : 'session-call') } catch (err) { throw new HostRequestNotSent(hostKey, err) }
  // Refused already (a daemon inside this process answers in the same turn): the open failed.
  const refused = streamOpenFailure(stream)
  if (refused) throw new HostRequestNotSent(hostKey, refused)
  let res: Response
  try {
    res = await requestOver(stream, 'POST', route, Buffer.from(JSON.stringify(body ?? {})), timeoutMs, CALL_HEADERS)
  } catch (err) {
    // A read sent with its open whose stream got no accept: the open failed, as one that waited
    // for the accept fails above.
    const open = streamOpenFailure(stream)
    if (open) throw new HostRequestNotSent(hostKey, open)
    throw readLinkFailure(route, body, err, endedByBound(err))
  }
  const text = await answerText(res)
  // 2026-12-10: these answers were 304 MB of one host's stream data in a server's first 20 minutes,
  // and only the route says which call brought them.
  // A session call names its member (sessions/call carries every allowlisted member, host-calls.ts).
  const member = (body as { target?: unknown; member?: unknown } | null)?.member
  const target = (body as { target?: unknown } | null)?.target
  const what = typeof member === 'string' ? ` ${typeof target === 'string' ? `${target}.` : ''}${member}` : ''
  noteWireText('host-call', `${hostKey} ${route.split('?')[0]}${what}`, text.length)
  return answerOf(res.status, text)
}

/**
 * What every call over a stream says of itself: its body is JSON, and its answer may come gzipped
 * (host-routes.ts sendJson packs a large one: a transcript's text over a stream's window waits for
 * acknowledgements, one more round trip of the link or two). A host that does not pack answers as before.
 */
const CALL_HEADERS = { 'content-type': 'application/json', 'accept-encoding': 'gzip' }
/**
 * The most an answer may unpack to: four bytes a character of the largest answer a host makes
 * (a read's, 32 MiB of characters: sessions/host-history-delta.ts HOST_ANSWER_MAX_CHARS).
 */
const ANSWER_MAX_BYTES = 128 * 1024 * 1024

/** The answer's text, unpacked off the event loop when it came gzipped. */
async function answerText(res: Response): Promise<string> {
  if (res.headers.get('content-encoding') !== 'gzip') return res.text()
  const packed = Buffer.from(await res.arrayBuffer())
  let out: Buffer
  try { out = await gunzipCapped(packed, ANSWER_MAX_BYTES) } catch (err) {
    throw new Error(`the host's answer could not be unpacked: ${err instanceof Error ? err.message : String(err)}`)
  }
  return out.toString('utf8')
}
