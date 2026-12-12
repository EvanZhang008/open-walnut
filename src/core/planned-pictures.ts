/**
 * The pictures a host session's text names: where each file goes on this disk, the host paths
 * it may be at, and how the browsers get them.
 *
 * A row a browser reads keeps the words its writer wrote, in the history and in the live stream
 * alike (session-history.ts rewriteHistoryRemoteImages, remote-session-manager.ts
 * processInbound). No read waits for a host, a path the host has no file for is never turned
 * into an address nothing can fill, and a reply reads the same while it streams and once it is
 * history. The read only PLANS each picture here and starts its fetch behind itself.
 *
 * The browser draws a picture from the words: it asks /api/local-image for the path as written,
 * on the session's host (a bare name: under the session's cwd). That request finds the plan by
 * the path it names and is answered from the plan's slot: the file when it is there, the fetch
 * on its way when one is, else a fetch it starts itself with every host path the plan guessed
 * (plannedPictureBytes). A request for a picture may wait for a host; a read of history never
 * does. This holds for every reader of a session's rows (its end, an older page, a fork's
 * ancestors, a subagent's view) and every kind of row.
 *
 * A request that failed because the host did not answer is not repeated by a browser on its
 * own. The browsers are told when it is worth asking again (`pictures:may-load`): a picture of
 * the session came, the host is due to be asked once more (PICTURE_TRIES times in all,
 * PICTURE_RETRY_MS apart), or the host's link is back (hostAnswersAgain). They then ask again
 * for the pictures of that host that did not load (web/src/utils/missed-pictures.ts).
 *
 * No reader gets a slot in its text: the /api/v1 history route keeps the words too, and a phone
 * asks /api/v1/media for the path as written with the session's id. That request is answered
 * from the same plan (media-v1.ts), so the phone's session is told like a browser's: the event
 * goes out on the phones' feed as `pictures-may-load` (events-v1.ts), and the app asks again.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { bus, EventNames } from './event-bus.js'
import {
  awaitPendingMirror, backfillMirrorSidecar, downloadToMirror, fetchRecentlyMissing, hasPendingMirror, resolveSessionMirrorPath,
  revalidateMirror, startMirrorDownload,
} from './remote-image-mirror.js'

export interface PlannedPicture {
  host: string
  sessionId: string
  /** Where its file goes on this disk. */
  slot: string
  /** The host paths it may be at, the likeliest first (a path written whole: itself). */
  candidates: string[]
  /** How often the host was asked for it without the file coming, and when it may be asked again. */
  retry: { tries: number; at: number }
  /** The names a browser's request finds it by (requestKey). */
  asks: string[]
  /**
   * The sessions whose panels draw it, each with the machine its browser asks (`''`: this one):
   * the row's own session on its host, and a fork that shows the row. They are who is told.
   */
  askers: Array<{ sessionId: string; host: string }>
}

export const PICTURE_TRIES = 3
export const PICTURE_RETRY_MS = 30_000
let retryMs = PICTURE_RETRY_MS

/** Plans kept: the one unseen longest leaves first. A picture whose plan left is asked of its host by the path as written. */
const MAX_PLANNED = 5_000
/** A session id as a request may name it: it becomes a folder name of the mirror. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/
const bySlot = new Map<string, PlannedPicture>()
const slotByAsk = new Map<string, string>()
/**
 * What a request names a picture by: the machine it asks (`''`: this one), the host path, and
 * for a bare name the session too. A bare name is a guess with several host paths behind it (a
 * tool's own path first), and two sessions in one folder can mean two files by `chart.png`: each
 * finds its own. A path written whole names one file of the host whoever asks.
 */
const requestKey = (host: string, hostPath: string, sessionId = ''): string => `${host}\u0000${hostPath}\u0000${sessionId}`

export interface PicturePlan {
  host: string
  sessionId: string
  slot: string
  candidates: readonly string[]
  /** The host path the browser asks for when it draws the words as written (a bare name: under the session's cwd). */
  askedAs: string
  /** The words are a bare name, not a whole path. */
  bare: boolean
  /**
   * Another session whose panel shows the row (a fork shows its ancestors' rows), and the machine
   * that session runs on (`''`: this one). Its browser asks that machine, by that session: those
   * requests find the plan too, and are answered from the host the row was written on.
   */
  shownBy?: { sessionId: string; host: string }
}

/**
 * The plan for the picture in `slot`, made on first sight. Seen again (another row, another read,
 * the stream and then the history), it is the same plan: its guesses are added to, and the count
 * of asks is one for the picture, not one per reader.
 */
export function planPicture(plan: PicturePlan): PlannedPicture {
  let picture = bySlot.get(plan.slot)
  if (picture) {
    // (Seen again: it is the newest now.)
    bySlot.delete(plan.slot)
    for (const candidate of plan.candidates) if (!picture.candidates.includes(candidate)) picture.candidates.push(candidate)
  } else {
    if (bySlot.size >= MAX_PLANNED) {
      const oldest = bySlot.values().next().value
      if (oldest) {
        bySlot.delete(oldest.slot)
        // (Only the names that still lead to it: a later plan may have taken one over.)
        for (const key of oldest.asks) if (slotByAsk.get(key) === oldest.slot) slotByAsk.delete(key)
      }
    }
    picture = { host: plan.host, sessionId: plan.sessionId, slot: plan.slot, candidates: [...plan.candidates], retry: { tries: 0, at: 0 }, asks: [], askers: [] }
  }
  bySlot.set(plan.slot, picture)
  const askers = [{ host: plan.host, sessionId: plan.sessionId }, ...(plan.shownBy ? [plan.shownBy] : [])]
  for (const asker of askers) {
    const key = requestKey(asker.host, plan.askedAs, plan.bare ? asker.sessionId : '')
    if (!picture.asks.includes(key)) picture.asks.push(key)
    slotByAsk.set(key, plan.slot)
    if (!picture.askers.some((a) => a.sessionId === asker.sessionId && a.host === asker.host)) picture.askers.push(asker)
  }
  return picture
}

/**
 * The plan a request for `hostPath` names: the path of a row's words, as the browser asks for
 * it. `host` is the machine the request asks (`''`: this one), `sessionId` the session whose
 * panel asks, when the request says (a bare name is found only with it).
 */
export function plannedPictureFor(host: string, hostPath: string, sessionId?: string): PlannedPicture | null {
  const slot = (sessionId && slotByAsk.get(requestKey(host, hostPath, sessionId))) || slotByAsk.get(requestKey(host, hostPath))
  const picture = (slot && bySlot.get(slot)) || null
  // A path written whole is one file whoever asks: a session that asks for a picture another
  // session's read planned is told with it when the picture may load.
  if (picture && sessionId && SESSION_ID.test(sessionId) && !picture.askers.some((a) => a.sessionId === sessionId && a.host === host)) {
    picture.askers.push({ sessionId, host })
  }
  return picture
}

/**
 * The plan for a picture a request names by a whole path of `host` when no read planned it (the
 * server started since the row was read, or the path is in no row): the request plans it. A
 * host that is away is then "not said yet", never "no such file", and whoever asked is told
 * when to ask again, as for a picture a row's read planned. Its slot is the one a read of the
 * session's row gives it (that read then finds this plan and asks the host for nothing more);
 * with no session named, `slotWithoutSession`. The browser's image route and the phone's media
 * route both plan here.
 */
export async function planRequestedPicture(host: string, hostPath: string, session: unknown, slotWithoutSession: string): Promise<PlannedPicture> {
  const sessionId = typeof session === 'string' && SESSION_ID.test(session) ? session : ''
  const slot = sessionId ? resolveSessionMirrorPath(sessionId, hostPath) : slotWithoutSession
  const picture = planPicture({ host, sessionId, slot, candidates: [hostPath], askedAs: hostPath, bare: false })
  // (A copy left there with no record of where it came from is checked against the host before it is served.)
  if (await fsp.stat(slot).then((s) => s.isFile(), () => false)) backfillMirrorSidecar(slot, host, hostPath)
  return picture
}

/** The plan whose file goes to `slot`: a request that names the slot itself (a row an older build read by it). */
export function plannedPictureInSlot(slot: string): PlannedPicture | null {
  return bySlot.get(slot) ?? null
}

/** The host answered that it has no file under any path guessed for the picture. */
export function pictureKnownMissing(picture: PlannedPicture): boolean {
  return picture.candidates.every((candidate) => fetchRecentlyMissing(picture.host, candidate))
}

/** The host has not said whether it has the file: it is not here, and not known to be missing. */
export function pictureUndecided(picture: PlannedPicture): boolean {
  return !fs.existsSync(picture.slot) && !pictureKnownMissing(picture)
}

/** A read may ask the host for it now: a fetch is on its way (it only joins), or the host was not asked too often and not too lately. */
export function pictureMayBeAsked(picture: PlannedPicture): boolean {
  return hasPendingMirror(picture.slot) || (picture.retry.tries < PICTURE_TRIES && Date.now() >= picture.retry.at)
}

/**
 * Ask the host for the picture's file: started, or joined when a fetch of its slot is on its way
 * (joining counts no ask: three readers of one open are one ask of the host, not three). When
 * the file came, the browsers are told: a request for it that failed earlier succeeds now. A
 * host that did not answer is to be asked again, and a picture's request is what asks: the
 * browsers are told when that time has come. A host that said "no such file" is news to nobody.
 *
 * EVERY fetch into a planned picture's slot starts here (a history read, the live stream, a
 * request): a fetch started past it would end with nobody told, and a request that ran out of
 * time waiting on it would never be repeated. `download` reads one host path into the slot (the
 * live stream reads through its own link); the guesses are tried one after another.
 */
export function askHostForPicture(
  picture: PlannedPicture,
  download: (hostPath: string) => Promise<boolean> = async (hostPath) => (await downloadToMirror(picture.host, hostPath, picture.slot)) !== null,
): Promise<boolean> {
  const joined = hasPendingMirror(picture.slot)
  const fetch = startMirrorDownload(picture.host, picture.slot, async () => {
    for (const candidate of [...picture.candidates]) {
      if (await download(candidate)) return true
    }
    return false
  })
  if (joined) return fetch
  picture.retry.tries++
  picture.retry.at = Date.now() + retryMs
  fetch.then((came) => {
    if (came) {
      picture.retry = { tries: 0, at: 0 }
      for (const asker of picture.askers) notePicturesMayLoad(asker.sessionId, asker.host)
    } else if (pictureUndecided(picture) && picture.retry.tries < PICTURE_TRIES) {
      for (const asker of picture.askers) notePicturesMayLoadLater(asker.sessionId, asker.host, retryMs)
    }
  }, () => {})
  return fetch
}

/**
 * The picture's bytes, for a request that names it by a path of a row's words or by its slot:
 * the file in its slot, else the fetch on its way, else a fetch started here (unless the host
 * just said it has no such file; someone is looking, so the count of asks does not hold it back:
 * what bounds these asks is the browser, which repeats a request only when it is told to and
 * then ever less often, web/src/utils/missed-pictures.ts). A file the host wrote after it said
 * "no such file" is found once that answer has aged out (remote-image-mirror.ts).
 * Null when it did not come within the mirror's bound for a request.
 */
export async function plannedPictureBytes(picture: PlannedPicture): Promise<Buffer | null> {
  const here = await fsp.stat(picture.slot).then((s) => s.isFile(), () => false)
  if (here) return (await revalidateMirror(picture.slot)) ?? (await fsp.readFile(picture.slot).catch(() => null))
  if (!hasPendingMirror(picture.slot)) {
    if (pictureKnownMissing(picture)) return null
    void askHostForPicture(picture)
  }
  // (A fetch that wrote the file and was still checking it with the host when the wait ran out: the file is here.)
  return (await awaitPendingMirror(picture.slot)) ?? fsp.readFile(picture.slot).catch(() => null)
}

// ── Telling the browsers ──

export const PICTURES_MAY_LOAD_DELAY_MS = 400
export const PICTURES_MAY_LOAD_GAP_MS = 2_000

/** Whom an event is for: a session's panel, and the machine its browser asks (a session that moved hosts has two). */
const toldKey = (sessionId: string, host: string): string => `${sessionId}\u0000${host}`
/** Per asker: its event on its way. */
const pending = new Map<string, ReturnType<typeof setTimeout>>()
/** Per asker: when its last event went (kept for one gap). */
const lastSent = new Map<string, number>()
/** Per asker: an event owed at a later time (notePicturesMayLoadLater). */
const later = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * "Pictures this session's panel asked of `host` (`''`: this machine) that did not load may load
 * now." The first event of
 * a session goes PICTURES_MAY_LOAD_DELAY_MS after its cause; after that at most one per
 * PICTURES_MAY_LOAD_GAP_MS: a page of a hundred pictures arriving one by one is a handful of
 * events. Not in the 'session:' family: hook dispatch and the host channel listen there.
 */
export function notePicturesMayLoad(sessionId: string, host: string): void {
  const key = toldKey(sessionId, host)
  if (pending.has(key)) return
  const now = Date.now()
  for (const [k, at] of lastSent) if (now - at >= PICTURES_MAY_LOAD_GAP_MS) lastSent.delete(k)
  const wait = Math.max(PICTURES_MAY_LOAD_DELAY_MS, (lastSent.get(key) ?? -Infinity) + PICTURES_MAY_LOAD_GAP_MS - now)
  const timer = setTimeout(() => {
    pending.delete(key)
    lastSent.set(key, Date.now())
    bus.emit(EventNames.PICTURES_MAY_LOAD, { sessionId, host }, ['web-ui'], { source: 'planned-pictures' })
  }, wait)
  timer.unref?.()
  pending.set(key, timer)
}

/** The same, `ms` from now: for a picture whose host did not answer and is to be asked again then. One owed per asker. */
export function notePicturesMayLoadLater(sessionId: string, host: string, ms: number): void {
  const key = toldKey(sessionId, host)
  if (later.has(key)) return
  const timer = setTimeout(() => {
    later.delete(key)
    notePicturesMayLoad(sessionId, host)
  }, ms)
  timer.unref?.()
  later.set(key, timer)
}

/** Per host: when its pictures were last given their asks back (hostAnswersAgain). */
const answeredAgainAt = new Map<string, number>()

/**
 * The link to `host` is back: the pictures of its sessions that were asked for and never
 * answered (the host was away, the read ran out of time) may be asked for again from the start,
 * and the browsers that hold those sessions are told, so a picture first read during an outage
 * of any length shows once the host is back, with no reopen. Once per PICTURE_RETRY_MS for a
 * host: a link that flaps gives the asks back once, not on every edge.
 */
export function hostAnswersAgain(host: string): void {
  const now = Date.now()
  if (now - (answeredAgainAt.get(host) ?? -Infinity) < retryMs) return
  answeredAgainAt.set(host, now)
  const askers = new Map<string, { sessionId: string; host: string }>()
  for (const picture of bySlot.values()) {
    // (Asked and not come: the count goes back to 0 when a file came, so the disk is read for few.)
    if (picture.host !== host || picture.retry.tries === 0 || !pictureUndecided(picture)) continue
    picture.retry = { tries: 0, at: 0 }
    for (const asker of picture.askers) askers.set(toldKey(asker.sessionId, asker.host), asker)
  }
  for (const asker of askers.values()) notePicturesMayLoad(asker.sessionId, asker.host)
}

/** Wire hostAnswersAgain to the host links (the server's start does); returns the unsubscribe. */
export function askPicturesAgainOnConnect(onHostConnected: (cb: (hostKey: string) => void) => () => void): () => void {
  return onHostConnected((hostKey) => { if (hostKey !== '__local__') hostAnswersAgain(hostKey) })
}

/** Test seam: how long a picture whose host did not answer waits before it is asked for again (the default with no value). */
export function _setPictureRetryForTesting(ms: number = PICTURE_RETRY_MS): void {
  retryMs = ms
}

/** Test seam: the sessions with an event on its way. */
export function _picturesMayLoadPendingForTesting(): string[] {
  return [...pending.keys()].map((key) => key.split('\u0000')[0]!)
}

/** Test seam: drop the events not yet sent; the plans stay. */
export function _dropPicturesMayLoadForTesting(): void {
  for (const timer of [...pending.values(), ...later.values()]) clearTimeout(timer)
  pending.clear()
  later.clear()
  lastSent.clear()
}

/** Test seam: forget every plan, and drop the events not yet sent. */
export function _resetPlannedPicturesForTesting(): void {
  bySlot.clear()
  slotByAsk.clear()
  answeredAgainAt.clear()
  _dropPicturesMayLoadForTesting()
}
