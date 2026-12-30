/**
 * The attachments a message names (pictures, uploaded files, spilled pastes) live on the
 * machine this server runs on. Before the message goes to a session on another host they are
 * copied there and the message names the host's copies; one that could not be copied keeps
 * its local path with the reason after it, and the sender is told in the session's chat, so
 * the agent is never handed a bare path that does not exist where it runs.
 *
 * ONE implementation for every way a message leaves for another host:
 *   - a session this server runs over a host's process manager (RemoteSessionManager
 *     .prepareOutbound, at the write);
 *   - a session its host runs and judges: its start (host-judged-runner.ts), its resume and
 *     every line handed to it (host-lines.ts), and an answer to its prompt
 *     (remote-judged-session.ts transport.prepareOutbound).
 * 2026-12-11: the second kind had no copy step at all. A picture pasted into a session a remote
 * host ran went there as `<the leader's images dir>/<file>`: the agent's Read answered "File does
 * not exist" five times, and the chat drew a broken image.
 * Guard: tests/web/routes/pictures-never-dropped.test.ts.
 *
 * Pictures take the picture lane (one fs.write beside the host's server folder, where its
 * user-line reader looks: user-line-images-core.ts); files and pastes take the chunked lane
 * (outbound-uploads.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { log } from '../logging/index.js'
import { findLocalImagePaths } from './session-io.js'
import { everyAttachmentBlock } from '../lib/attachment-headers.js'
import {
  attachedFilePaths, attachmentBlocks, findShippableFiles, localShipRoots, rewriteShipped, shipFile, UPLOAD_PART_CAPABILITY,
  type ShipOutcome, type ShippableFile,
} from './outbound-uploads.js'
import { revokedAs } from '../core/session-channel/revoked-hosts.js'
import { asPersonCall } from '../core/session-channel/person-call.js'
import { isOwnMachineHost } from '../core/own-machine.js'
import type { DaemonConnection } from './daemon-connection.js'

export const LINK_DOWN_REASON = 'the link to this host was down'

/** Whose message it is: the host files a shipped file under that task, and the chat that hears of a failure. */
export interface AttachmentOwner {
  sessionId?: string | null
  taskId?: string | null
}

/** The part of a host's command link the copy needs (DaemonConnection has it). */
export type AttachmentLink = Pick<DaemonConnection, 'connected' | 'send' | 'hasCapability' | 'remoteDaemonDir'>

const isThere = (p: string): Promise<boolean> => fs.promises.access(p).then(() => true, () => false)

/** The files of this machine `message` names that `prepare` would copy or mark. No link is touched to ask. */
async function localAttachmentPaths(message: string): Promise<string[]> {
  if (!message) return []
  const found = new Set(await findLocalImagePaths(message))
  const listed = attachmentBlocks(message).filter((block) => block.kind !== 'narration').flatMap((block) => block.paths)
  for (const p of new Set([...listed, ...attachedFilePaths(message)])) if (path.isAbsolute(p) && await isThere(p)) found.add(p)
  return [...found]
}

/** Does `message` name a file of this machine that `prepare` would copy or mark? */
export async function namesLocalAttachment(message: string): Promise<boolean> {
  return (await localAttachmentPaths(message)).length > 0
}

/**
 * What the copies of one hand did, for words that name the same files again (a second line, the
 * send's own copy of its words, a start's preview beside its spilled text): a file crosses once,
 * and one that failed reads the same everywhere.
 */
export interface CopyRecord {
  /** This machine's path -> the host's copy. */
  copied: Map<string, string>
  /** This machine's path -> why it was not copied. */
  failed: Map<string, string>
}
export const newCopyRecord = (): CopyRecord => ({ copied: new Map(), failed: new Map() })

/** `text` naming the host's copy of every path `record` says was copied (the longest path first, so none cuts another). */
function withCopied(text: string, record: CopyRecord): string {
  for (const [here, there] of [...record.copied].sort((a, b) => b[0].length - a[0].length)) text = text.split(here).join(there)
  return text
}

/** How long a picture written to a host is taken to be there still (a line that goes again writes nothing twice). */
const PICTURE_THERE_MS = 10 * 60_000
/** How long a failure the sender was told of is not told again. */
const TOLD_MS = 60 * 60_000

/** The attachments of the messages that go to one host, for one session (or one start). */
export class OutboundAttachments {
  /** Local file (resolved) → its copy on the host, for files already sent (outbound-uploads.ts). */
  private shipped = new Map<string, string>()
  /**
   * Local file (resolved) → its ship in flight. Two sends naming the same file
   * at once (a queued line and a resend) share one, so the host never takes two
   * interleaved copies of one upload id.
   */
  private shipping = new Map<string, Promise<ShipOutcome>>()

  /** What the sender was already told did not go, and when (`tellOnce`): a line that goes again says it once. */
  private told = new Map<string, number>()
  /** Picture (path, size, time) -> its copy on the host and when it was written. */
  private pictures = new Map<string, { there: string; at: number }>()

  /** `tellOnce`: a failure of one file for one reason reaches the chat once (a line a host's hand tries again). */
  constructor(private readonly hostKey: string, private readonly o: { tellOnce?: boolean } = {}) {}

  /** Forget what was shipped (the session ended). */
  clear(): void {
    this.shipped.clear()
    this.shipping.clear()
    this.told.clear()
    this.pictures.clear()
  }

  /**
   * `message` as the host should read it: every attachment copied there and named by its path there.
   * `record` takes what each file's copy did, for a caller that holds the same words a second time.
   */
  prepare(message: string, conn: AttachmentLink | null | undefined, owner: AttachmentOwner = {}, record?: CopyRecord): Promise<string> {
    // A line's pictures and files on a revoked host: the queue hands out only a person's lines there
    // (session-message-queue.ts parkAutomatedOnRevoked), so they go as that person's (person-call.ts).
    if (revokedAs(this.hostKey)) return asPersonCall(() => this.prepareNow(message, conn, owner, record))
    return this.prepareNow(message, conn, owner, record)
  }

  private async prepareNow(message: string, conn: AttachmentLink | null | undefined, owner: AttachmentOwner, record?: CopyRecord): Promise<string> {
    // No link: nothing can be copied, so every attachment the message lists is a failure, said to
    // the agent on its line and to the sender in the chat (never a bare local path passed on).
    if (!conn?.connected) return this.markUndelivered(message, LINK_DOWN_REASON, owner, record)

    let rewritten = message

    // Upload local images to the host (path rewritten to its location there).
    // A picture sent as a file (one too big for the picture lane is listed under
    // the files header) is read whole by fs.write here, so a path listed under a
    // files or paste header takes shipLocalFiles' chunked lane, whatever its extension.
    const asFiles = attachedFilePaths(message)
    const imagePaths = (await findLocalImagePaths(message)).filter((p) => !asFiles.has(p))
    // A picture the host would not take keeps its local path WITH the reason after it (the
    // files lane's note, outbound-uploads.ts rewriteShipped): before, the bare local path went
    // on, and the agent was handed a file that does not exist there with no word why.
    const imageFailed = new Map<string, string>()
    for (const localPath of imagePaths) {
      try {
        // Written there a moment ago (a line that goes again, the same picture in the next line): not sent twice.
        const stat = await fs.promises.stat(localPath)
        const key = `${localPath}\n${stat.size}\n${stat.mtimeMs}`
        const known = this.pictures.get(key)
        if (known && Date.now() - known.at < PICTURE_THERE_MS) {
          rewritten = rewritten.split(localPath).join(known.there)
          record?.copied.set(localPath, known.there)
          continue
        }
        const data = await fs.promises.readFile(localPath)
        // Beside the host's server folder (/tmp/open-walnut-images, or ~/.cache/open-walnut-images
        // when /tmp is unusable on this host): never inside it, which fs.write refuses.
        const remotePath = `${conn.remoteDaemonDir || '/tmp/open-walnut'}-images/${path.basename(localPath)}`

        const result = await conn.send('fs.write', {
          path: remotePath,
          data: data.toString('base64'),
          encoding: 'base64',
        })
        // send() RESOLVES with {ok:false} on a host-side error — it only
        // throws on transport failure. Rewriting regardless pointed the CLI at
        // a remote path that was never written, so Claude got a bogus
        // "file not found" for a path the user never typed. Keep the original
        // local path on failure (the SCP-era transfer had the same contract).
        if (!result.ok) {
          log.session.warn('attachments: picture refused by the host — keeping local path', {
            localPath, remotePath, host: this.hostKey, error: result.error,
          })
          imageFailed.set(localPath, String(result.error ?? 'the host refused the picture'))
          continue
        }

        rewritten = rewritten.split(localPath).join(remotePath)
        this.pictures.set(key, { there: remotePath, at: Date.now() })
        record?.copied.set(localPath, remotePath)
      } catch (err) {
        log.session.warn('attachments: picture upload failed', {
          localPath, host: this.hostKey, error: err instanceof Error ? err.message : String(err),
        })
        imageFailed.set(localPath, err instanceof Error ? err.message : String(err))
      }
    }
    if (imageFailed.size > 0) {
      // Wherever the block stands: pictures are found in the whole text, behind an envelope or a carried conversation too.
      rewritten = rewriteShipped(rewritten, new Map(), imageFailed, { anywhere: true })
      this.tellUndelivered(imageFailed, owner)
      for (const [p, why] of imageFailed) record?.failed.set(p, why)
    }

    return this.shipLocalFiles(rewritten, conn, owner, record)
  }

  /** Every attachment `message` lists that exists here, marked as not copied for `reason`. */
  private markUndelivered(message: string, reason: string, owner: AttachmentOwner, record?: CopyRecord): string {
    const failed = new Map<string, string>()
    for (const block of everyAttachmentBlock(message.split('\n'))) {
      if (block.kind === 'narration') continue
      for (const p of block.paths) if (path.isAbsolute(p) && fs.existsSync(p)) failed.set(p, reason)
    }
    if (failed.size === 0) return message
    this.tellUndelivered(failed, owner)
    for (const [p, why] of failed) record?.failed.set(p, why)
    return rewriteShipped(message, new Map(), failed, { anywhere: true })
  }

  /**
   * The sender's half of an attachment that did not reach the host: an error row in the
   * session's chat (session:system-event), right where the message went. The agent's half is
   * the note on its line (rewriteShipped). This runs at delivery, after the send was accepted,
   * so the chat is the one place left to say it.
   */
  private tellUndelivered(failed: Map<string, string>, owner: AttachmentOwner): void {
    const sessionId = owner.sessionId
    if (this.o.tellOnce) {
      // A copy: the caller still writes every failure's reason on its line.
      failed = new Map(failed)
      const now = Date.now()
      for (const [p, why] of [...failed]) {
        const key = `${p}\n${why}`
        if (now - (this.told.get(key) ?? -Infinity) < TOLD_MS) failed.delete(p)
        else this.told.set(key, now)
      }
    }
    if (failed.size === 0 || !sessionId) return
    const names = [...failed.keys()].map((p) => path.basename(p))
    const reason = [...new Set(failed.values())].join('; ')
    const taskId = owner.taskId
    const host = this.hostKey
    log.session.warn('attachments did not reach the host; the sender is told', { host, sid: sessionId, count: failed.size, reason })
    void Promise.all([import('../core/event-bus.js'), import('../core/hosts/host-display-name.js')]).then(([{ bus, EventNames }, { hostDisplayName }]) => {
      const one = failed.size === 1
      const message = `${one ? `The attachment ${names[0]} did not` : `${failed.size} attachments (${names.join(', ')}) did not`} reach ${hostDisplayName(host)} (${reason}). The agent was told it cannot open ${one ? 'it' : 'them'}; send ${one ? 'it' : 'them'} again.`
      bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId, ...(taskId ? { taskId } : {}), variant: 'error' as const, message },
        ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    }).catch(() => {})
  }

  /**
   * Walnut's own files the message names (an attachment uploaded before the
   * session existed, a spilled paste) exist only here: send them to the host in
   * chunks and name the host's copy (outbound-uploads.ts). A file that could not
   * be sent (the host refused it, its server has no `upload.part`, the link
   * failed) keeps its local path with a note after it, so the agent is told why
   * it cannot open it rather than handed a path that does not exist there.
   */
  private async shipLocalFiles(message: string, conn: AttachmentLink, owner: AttachmentOwner, record?: CopyRecord): Promise<string> {
    if (!conn.connected) return this.markUndelivered(message, LINK_DOWN_REASON, owner, record)
    const { getConnectedDaemonConnection } = await import('./daemon-connection.js')
    const files = findShippableFiles(message, localShipRoots(getConnectedDaemonConnection('__local__')?.taskDirRoot))
    if (files.length === 0) return message
    const shipped = new Map<string, string>()
    const failed = new Map<string, string>()
    if (!conn.hasCapability(UPLOAD_PART_CAPABILITY)) {
      log.session.warn('attachments: host cannot take files yet, keeping local paths', { host: this.hostKey, count: files.length })
      for (const file of files) failed.set(file.localPath, "this host's Walnut server cannot take files yet")
      this.tellUndelivered(failed, owner)
      for (const [p, why] of failed) record?.failed.set(p, why)
      return rewriteShipped(message, shipped, failed, { anywhere: true })
    }
    for (const file of files) {
      const outcome = await this.shipOnce(file, conn, owner)
      if (outcome.ok) { shipped.set(file.localPath, outcome.path); record?.copied.set(file.localPath, outcome.path) }
      else { failed.set(file.localPath, outcome.reason); record?.failed.set(file.localPath, outcome.reason) }
    }
    this.tellUndelivered(failed, owner)
    return rewriteShipped(message, shipped, failed, { anywhere: true })
  }

  /** One file to the host, at most one ship of it at a time; a shipped one is not sent again. */
  private shipOnce(file: ShippableFile, conn: AttachmentLink, owner: AttachmentOwner): Promise<ShipOutcome> {
    const known = this.shipped.get(file.readPath)
    if (known) return Promise.resolve({ ok: true, path: known })
    const inFlight = this.shipping.get(file.readPath)
    if (inFlight) return inFlight
    const fileOwner = { ...(owner.sessionId ? { sessionId: owner.sessionId } : {}), ...(owner.taskId ? { taskId: owner.taskId } : {}), home: WALNUT_HOME }
    const ship = shipFile(file, (cmd, params, timeoutMs) => conn.send(cmd, params, timeoutMs) as Promise<Record<string, unknown>>, fileOwner)
      .then((outcome): ShipOutcome => {
        if (outcome.ok) this.shipped.set(file.readPath, outcome.path)
        else log.session.warn('attachments: file refused by the host, keeping local path', { localPath: file.localPath, host: this.hostKey, reason: outcome.reason })
        return outcome
      }, (err: unknown): ShipOutcome => {
        const reason = err instanceof Error ? err.message : String(err)
        log.session.warn('attachments: file upload failed', { localPath: file.localPath, host: this.hostKey, error: reason })
        return { ok: false, reason }
      })
      .finally(() => { this.shipping.delete(file.readPath) })
    this.shipping.set(file.readPath, ship)
    return ship
  }
}

// ── A session its host runs ──────────────────────────────────────────
// This server never writes that session's lines itself: it hands their words to the host's
// server (docs/plan/one-service-every-host.md), so the copy happens at the hand. The bytes go
// over the host's command link (the lines go over the session channel): with no such link the
// words go on with the reason after each path and the sender is told, as on a link that is down.

/** How long a hand waits for the host's command link when none is up. */
const HOST_LINK_WAIT_MS = 10_000
/** After a dial that got no link, how long the next hands to that host go without dialling again. */
const NO_LINK_MEMO_MS = 15_000
/** Sessions whose shipped files are remembered (the oldest forgotten first). */
const MAX_HOST_SESSIONS = 200
const hostSessions = new Map<string, OutboundAttachments>()
/** Host name -> until when a dial of it is not tried again. */
const noLinkUntil = new Map<string, number>()

function shipperOf(host: string, sessionId: string | null | undefined): OutboundAttachments {
  // A start has no session yet: nothing to remember it by.
  if (!sessionId) return new OutboundAttachments(host, { tellOnce: true })
  const key = `${host}\n${sessionId}`
  const known = hostSessions.get(key)
  if (known) return known
  const made = new OutboundAttachments(host, { tellOnce: true })
  hostSessions.set(key, made)
  if (hostSessions.size > MAX_HOST_SESSIONS) hostSessions.delete(hostSessions.keys().next().value!)
  return made
}

/**
 * The command link to the machine `hosts` name (its names, the likeliest first): one that is up,
 * else each name dialled in turn inside one wait; null when none answers. A dial that got no link
 * is not tried again for a moment, so the lines of one hand do not each wait for it.
 */
async function hostLink(hosts: readonly string[]): Promise<AttachmentLink | null> {
  const { getConnectedDaemonConnection } = await import('./daemon-connection.js')
  for (const h of hosts) {
    const up = getConnectedDaemonConnection(h)
    if (up) return up
  }
  const { linkWithin, LinkWaitTimeout } = await import('../core/hosts/link-within.js')
  // Each name its share of the one wait, so a first name that hangs leaves the second its turn.
  const each = Math.ceil(HOST_LINK_WAIT_MS / hosts.length)
  for (const h of hosts) {
    const left = each
    if ((noLinkUntil.get(h) ?? 0) > Date.now()) continue
    try {
      // Its wait running out is the next name, unlogged (the dial goes on in the pool).
      const conn = await linkWithin(h, left).catch((err: unknown) => { if (err instanceof LinkWaitTimeout) return null; throw err })
      if (conn?.connected) { noLinkUntil.delete(h); return conn }
    } catch (err) {
      // A name this server does not dial (a host id, a host reached only through its door) answers at once: the next name.
      log.session.info('attachments: no command link to the host', { host: h, error: err instanceof Error ? err.message : String(err) })
    }
    noLinkUntil.set(h, Date.now() + NO_LINK_MEMO_MS)
  }
  return null
}

/**
 * `message` as a session `host` runs should read it. A message that names no file of this
 * machine (nearly all of them) comes back as it is, and no link is touched. `alias`: another
 * name the same machine's link may go by (the name the session row carries). `record`: what the
 * earlier words of the same hand did; a file they copied is named by its copy with no second
 * copy, and one they could not copy reads the same here.
 */
export async function shipForHostSession(host: string, message: string, owner: AttachmentOwner = {}, alias?: string | null, record?: CopyRecord): Promise<string> {
  if (isOwnMachineHost(host) || !message) return message
  const words = record ? withCopied(message, record) : message
  const local = await localAttachmentPaths(words)
  if (local.length === 0) return words
  if (record && local.every((p) => record.failed.has(p))) return rewriteShipped(words, new Map(), record.failed, { anywhere: true })
  const hosts = alias && alias !== host && !isOwnMachineHost(alias) ? [host, alias] : [host]
  // A revoked host's session channel takes nothing (revoked-reach.ts `channel`): these words will
  // not reach it, so no file of theirs is written there either.
  if (hosts.some((h) => revokedAs(h))) return words
  return shipperOf(host, owner.sessionId).prepare(words, await hostLink(hosts), owner, record)
}

/** Test seam: forget every session's shipped files and every remembered failed dial. */
export function _resetHostSessionAttachmentsForTesting(): void {
  hostSessions.clear()
  noLinkUntil.clear()
}
