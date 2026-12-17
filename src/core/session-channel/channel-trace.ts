/**
 * One log line per step of a session channel link, at both ends (channel.ts), so a link that opens
 * and carries nothing can be told apart from one that replays a long backlog or waits behind other
 * traffic: neither end said when a link attached, resumed, sent or got its first frame, or caught
 * up (2026-12-17: the Mac asked clouddev for one owed row six times over 90 s, clouddev ran each
 * resync, and no frame reached the Mac; which of those it was is still unknown).
 *
 *   host    attached {role, dialedHere} -> resumed {after, logId, floor, head} (or listening) ->
 *           first frame sent {ms} -> caught up {ms, rows, replayed, sentUpTo}
 *   leader  attached {hostId} -> resuming {after, head, floor} -> first frame after the resume
 *           {op, ms} -> caught up {ms, applied, position}
 *
 * Each is said once per link, at info: a link opens a few times a day.
 */
import type { ChannelFrame, ChannelLink } from './channel.js'

type Say = ((level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void) | undefined

/** `raw` with every send noted first (`onSent`), its other members as they are. */
export function tracedLink(raw: ChannelLink, onSent: () => void): ChannelLink {
  const link: ChannelLink = {
    send: (frame: ChannelFrame) => { onSent(); raw.send(frame) },
    close: (why?: string) => raw.close(why),
  }
  if (raw.sendText) link.sendText = (text: string) => { onSent(); raw.sendText!(text) }
  if (raw.buffered) link.buffered = () => raw.buffered!()
  if (raw.peerMaxBytes !== undefined) link.peerMaxBytes = raw.peerMaxBytes
  if (raw.role !== undefined) link.role = raw.role
  if (raw.readsAhead !== undefined) link.readsAhead = raw.readsAhead
  if (raw.dialedHere !== undefined) link.dialedHere = raw.dialedHere
  return link
}

export interface HostReaderTrace {
  /** The reader's resume or listen passed the link's start. */
  started(op: 'resume' | 'listen', data: Record<string, unknown>): void
  /** A frame went to the reader (the first after its start is said). */
  sent(): void
  /** Its rows go first: this many. */
  rows(n: number): void
  /** Records read back from the log and sent. */
  replayed(n: number): void
  caughtUp(data: Record<string, unknown>): void
}

export function hostReaderTrace(link: ChannelLink, say: Say, now: () => number = Date.now): HostReaderTrace {
  const role = link.role ?? 'unknown'
  say?.('info', 'session channel: a reader\'s link attached', { role, dialedHere: link.dialedHere === true })
  let startedAt: number | null = null
  let op = ''
  let saidFirst = false
  let saidCaughtUp = false
  let rows = -1
  let replayed = 0
  return {
    started(o, data) {
      startedAt = now()
      op = o
      say?.('info', o === 'resume' ? 'session channel: the leader resumed on a link' : 'session channel: a listener linked', { role, ...data })
    },
    sent() {
      if (startedAt === null || saidFirst) return
      saidFirst = true
      say?.('info', 'session channel: the first frame went to a reader after its start', { role, op, ms: now() - startedAt })
    },
    rows(n) { rows = n },
    replayed(n) { replayed += n },
    caughtUp(data) {
      if (startedAt === null || saidCaughtUp) return
      saidCaughtUp = true
      say?.('info', 'session channel: a reader caught up', { role, op, ms: now() - startedAt, ...(rows >= 0 ? { rows } : {}), replayed, ...data })
    },
  }
}

export interface LeaderLinkTrace {
  frame(hostId: string, op: string): void
  resumed(hostId: string, data: Record<string, unknown>): void
  applied(n: number): void
  caughtUp(hostId: string, position: number): void
}

export function leaderLinkTrace(say: Say, hostId: string, now: () => number = Date.now): LeaderLinkTrace {
  say?.('info', 'session channel: a link to the host attached; waiting for its hello', { hostId })
  let resumedAt: number | null = null
  let saidFirst = false
  let saidCaughtUp = false
  let applied = 0
  return {
    frame(host, op) {
      if (resumedAt === null || saidFirst || op === 'hello') return
      saidFirst = true
      say?.('info', 'session channel: the first frame from the host after the resume arrived', { hostId: host || hostId, op, ms: now() - resumedAt })
    },
    resumed(host, data) {
      resumedAt = now()
      say?.('info', 'session channel: resuming the host', { hostId: host || hostId, ...data })
    },
    applied(n) { applied += n },
    caughtUp(host, position) {
      if (saidCaughtUp) return
      saidCaughtUp = true
      say?.('info', 'session channel: caught up with the host', { hostId: host || hostId, ms: resumedAt === null ? null : now() - resumedAt, applied, position })
    },
  }
}
