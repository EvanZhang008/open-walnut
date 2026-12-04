/**
 * Saved messages: words a person put aside in a session's composer ("Save for later") to send
 * themselves later. 2026-11-22, the user: "queue the message, like it won't send until we click
 * send, people can queue multiple messages".
 *
 * They are NOT queue rows. The session's send queue (session-message-queue.ts) has many ways that
 * send a row by themselves (the delivery retry, a session Retry, a turn end, an engine switch, a
 * host hand); a saved message must never go by itself, so it lives in its own store that nothing
 * but the person's own action reads. Sending one is the client's normal send of its words, so
 * everything a typed send does (hints, threads, pictures, the Queued bubble) is the same:
 *
 *   claim (with the version the person saw) -> the client sends its words -> remove (sent)
 *                                            \-> release (the send was refused: it stays saved)
 *
 * A claim answers "changed" when another device edited it since, "gone" when it was removed, and
 * "sending" while another device is sending it, so two devices never both send it. A claim a
 * client never settled lapses after CLAIM_TTL_MS and the message shows as saved again.
 *
 * One JSON file, WALNUT_HOME/session-saved-messages.json, on the leader (a replica relays its
 * requests: session-saved-v1.ts). Every write is a locked read-modify-write.
 */

import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { WALNUT_HOME } from '../../constants.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { withFileLock } from '../../utils/file-lock.js'
import { bus, EventNames } from '../event-bus.js'
import { log } from '../../logging/index.js'

export const SAVED_MESSAGES_FILE = (): string => path.join(WALNUT_HOME, 'session-saved-messages.json')

/** One message's words. */
export const MAX_SAVED_TEXT = 64 * 1024
/** Saved messages per session. */
export const MAX_SAVED_PER_SESSION = 100
export const MAX_SAVED_IMAGES = 10
/** A claim no client settled frees the message after this long. */
export const CLAIM_TTL_MS = 2 * 60_000
/** A removed message can be put back (Undo) this long. */
export const RESTORE_WINDOW_MS = 60_000

/** A picture of a saved message, by its upload (never its bytes). */
export interface SavedImage { name: string; mediaType: string; url: string }

export interface SavedMessage {
  id: string
  text: string
  images?: SavedImage[]
  createdAt: number
  updatedAt: number
  /** Raised by every edit: a claim names the version the person saw. */
  version: number
  /** `messageId`: the id the client sends the words under, when it told it: an accepted send
   *  under that id removes this message on the leader by itself (settleSavedByMessageId). */
  claim?: { token: string; at: number; messageId?: string }
}

/** What a client reads: `sending` while a live claim holds it. */
export interface SavedMessageView {
  id: string
  text: string
  images?: SavedImage[]
  createdAt: number
  updatedAt: number
  version: number
  sending?: true
}

interface Removed { item: SavedMessage; at: number }

interface SavedStore {
  version: 1
  sessions: Record<string, SavedMessage[]>
  /** Recently removed, by session and id, for Undo. */
  removed?: Record<string, Record<string, Removed>>
}

export type SavedRefusal = 'changed' | 'gone' | 'sending' | 'full' | 'invalid'

export type SavedResult =
  | { ok: true; item: SavedMessageView }
  | { ok: false; outcome: SavedRefusal; message: string; item?: SavedMessageView }

const SID_RE = /^[A-Za-z0-9_-]{1,128}$/
const ID_RE = /^sv-[A-Za-z0-9-]{1,64}$/
const CLIENT_ID_RE = /^[A-Za-z0-9-]{8,64}$/
const TOKEN_RE = /^[A-Za-z0-9-]{8,64}$/
/** A send's client id (chat-send-once.ts validChatMessageId, session qm- ids). */
const MESSAGE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/

export class SavedMessageInputError extends Error {
  readonly status = 400
  readonly code = 'invalid_saved_message'
  constructor(message: string) { super(message); this.name = 'SavedMessageInputError' }
}

function checkSid(sessionId: string): void {
  if (!SID_RE.test(sessionId)) throw new SavedMessageInputError('Invalid session id')
}

function checkId(id: string): void {
  if (!ID_RE.test(id)) throw new SavedMessageInputError('Invalid saved message id')
}

function liveClaim(m: SavedMessage, now: number): boolean {
  return !!m.claim && now - m.claim.at < CLAIM_TTL_MS
}

export function viewOf(m: SavedMessage, now = Date.now()): SavedMessageView {
  return {
    id: m.id, text: m.text, ...(m.images?.length ? { images: m.images } : {}),
    createdAt: m.createdAt, updatedAt: m.updatedAt, version: m.version,
    ...(liveClaim(m, now) ? { sending: true as const } : {}),
  }
}

/** Pictures a client may store: uploads by their URL, nothing else. */
export function imagesOf(raw: unknown): SavedImage[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new SavedMessageInputError('images must be an array')
  if (raw.length > MAX_SAVED_IMAGES) throw new SavedMessageInputError(`At most ${MAX_SAVED_IMAGES} pictures`)
  return raw.map((img) => {
    const o = (img ?? {}) as Record<string, unknown>
    const url = typeof o.url === 'string' ? o.url : ''
    if (!/^\/api\/images\/[A-Za-z0-9._-]{1,200}$/.test(url)) {
      throw new SavedMessageInputError('A picture must be uploaded before it is saved')
    }
    const mediaType = typeof o.mediaType === 'string' && /^image\/[a-z0-9.+-]{1,40}$/.test(o.mediaType) ? o.mediaType : 'image/png'
    const name = typeof o.name === 'string' ? o.name.slice(0, 200) : 'image'
    return { name, mediaType, url }
  })
}

function textOf(raw: unknown, images: SavedImage[]): string {
  if (raw !== undefined && typeof raw !== 'string') throw new SavedMessageInputError('text must be a string')
  const text = typeof raw === 'string' ? raw : ''
  if (text.length > MAX_SAVED_TEXT) throw new SavedMessageInputError('The message is too long to save')
  if (!text.trim() && images.length === 0) throw new SavedMessageInputError('Nothing to save')
  return text
}

async function readStore(): Promise<SavedStore> {
  const raw = await readJsonFile<Partial<SavedStore>>(SAVED_MESSAGES_FILE(), {})
  return {
    version: 1,
    sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    ...(raw.removed && typeof raw.removed === 'object' ? { removed: raw.removed } : {}),
  }
}

function prune(s: SavedStore, now: number): void {
  for (const [sid, ids] of Object.entries(s.removed ?? {})) {
    for (const [id, r] of Object.entries(ids)) if (now - r.at > RESTORE_WINDOW_MS) delete ids[id]
    if (Object.keys(ids).length === 0) delete s.removed![sid]
  }
  for (const [sid, list] of Object.entries(s.sessions)) if (list.length === 0) delete s.sessions[sid]
}

function order(list: SavedMessage[]): SavedMessage[] {
  return list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
}

/** One locked change of the store; `changed` sessions are told to every browser. `quiet` writes
 *  a change no one needs to hear about (a claim renewed by the device that holds it). */
async function mutate<T>(fn: (s: SavedStore, now: number) => { result: T; changed?: string[]; quiet?: boolean }): Promise<T> {
  const out = await withFileLock(SAVED_MESSAGES_FILE(), async () => {
    const s = await readStore()
    const now = Date.now()
    const r = fn(s, now)
    if (r.changed?.length || r.quiet) {
      prune(s, now)
      await writeJsonFile(SAVED_MESSAGES_FILE(), s, { durable: true })
    }
    return r
  })
  for (const sessionId of out.changed ?? []) {
    bus.emit(EventNames.SAVED_MESSAGES_CHANGED, { sessionId }, ['web-ui'], { source: 'saved-messages' })
  }
  return out.result
}

export async function listSaved(sessionId: string): Promise<SavedMessageView[]> {
  checkSid(sessionId)
  const s = await readStore()
  const now = Date.now()
  return order([...(s.sessions[sessionId] ?? [])]).map((m) => viewOf(m, now))
}

/** Save words; the same `clientId` again answers the message it made (a retried request). */
export async function addSaved(sessionId: string, input: { text?: unknown; images?: unknown; clientId?: unknown }): Promise<SavedResult> {
  checkSid(sessionId)
  const images = imagesOf(input.images)
  const text = textOf(input.text, images)
  const clientId = typeof input.clientId === 'string' && CLIENT_ID_RE.test(input.clientId) ? input.clientId : undefined
  const id = `sv-${clientId ?? randomUUID()}`
  return mutate<SavedResult>((s, now) => {
    const list = s.sessions[sessionId] ?? []
    const same = list.find((m) => m.id === id)
    if (same) return { result: { ok: true, item: viewOf(same, now) } }
    if (list.length >= MAX_SAVED_PER_SESSION) {
      return { result: { ok: false, outcome: 'full', message: `At most ${MAX_SAVED_PER_SESSION} saved messages per session` } }
    }
    const item: SavedMessage = { id, text, ...(images.length ? { images } : {}), createdAt: now, updatedAt: now, version: 1 }
    s.sessions[sessionId] = order([...list, item])
    return { result: { ok: true, item: viewOf(item, now) }, changed: [sessionId] }
  })
}

function find(s: SavedStore, sessionId: string, id: string): SavedMessage | undefined {
  return (s.sessions[sessionId] ?? []).find((m) => m.id === id)
}

const GONE: SavedResult = { ok: false, outcome: 'gone', message: 'This saved message was removed (on another device?)' }

/** Change the words of the version the person saw. */
export async function editSaved(sessionId: string, id: string, input: { text?: unknown; version?: unknown }): Promise<SavedResult> {
  checkSid(sessionId); checkId(id)
  // An edit names the version it was made on, so it never overwrites words it did not see.
  if (typeof input.version !== 'number') throw new SavedMessageInputError('version is required')
  const m0 = { images: [] as SavedImage[] }
  return mutate<SavedResult>((s, now) => {
    const m = find(s, sessionId, id)
    if (!m) return { result: GONE }
    const text = textOf(input.text, m.images ?? m0.images)
    if (liveClaim(m, now)) return { result: { ok: false, outcome: 'sending', message: 'It is being sent', item: viewOf(m, now) } }
    // A lapsed claim ends with the edit: a late removal under its token must not take the new words.
    if (m.claim) delete m.claim
    if (input.version !== m.version) {
      return { result: { ok: false, outcome: 'changed', message: 'It was changed on another device: this is the newer version', item: viewOf(m, now) } }
    }
    if (m.text === text) return { result: { ok: true, item: viewOf(m, now) }, quiet: true }
    m.text = text; m.updatedAt = now; m.version += 1
    return { result: { ok: true, item: viewOf(m, now) }, changed: [sessionId] }
  })
}

/**
 * Remove one: the person deleted it, or (with its claim's `token`) its send was accepted.
 * A deleted one can be put back for RESTORE_WINDOW_MS (restoreSaved); a sent one cannot.
 */
export async function removeSaved(sessionId: string, id: string, opts: { token?: unknown } = {}): Promise<SavedResult> {
  checkSid(sessionId); checkId(id)
  const token = typeof opts.token === 'string' && TOKEN_RE.test(opts.token) ? opts.token : undefined
  return mutate<SavedResult>((s, now) => {
    const list = s.sessions[sessionId] ?? []
    const m = list.find((x) => x.id === id)
    if (!m) return { result: GONE }
    if (!token && liveClaim(m, now)) return { result: { ok: false, outcome: 'sending', message: 'It is being sent', item: viewOf(m, now) } }
    if (token && m.claim?.token !== token) return { result: { ok: false, outcome: 'changed', message: 'Another device holds it now', item: viewOf(m, now) } }
    s.sessions[sessionId] = list.filter((x) => x !== m)
    if (!token) {
      s.removed ??= {}
      ;(s.removed[sessionId] ??= {})[id] = { item: { ...m, claim: undefined }, at: now }
    }
    return { result: { ok: true, item: viewOf(m, now) }, changed: [sessionId] }
  })
}

/** Undo a delete: the message comes back in its place (its saved time keeps the order). */
export async function restoreSaved(sessionId: string, id: string): Promise<SavedResult> {
  checkSid(sessionId); checkId(id)
  return mutate<SavedResult>((s, now) => {
    const r = s.removed?.[sessionId]?.[id]
    const list = s.sessions[sessionId] ?? []
    const here = list.find((m) => m.id === id)
    if (here) return { result: { ok: true, item: viewOf(here, now) } }
    if (!r || now - r.at > RESTORE_WINDOW_MS) return { result: { ok: false, outcome: 'gone', message: 'It can no longer be put back' } }
    delete s.removed![sessionId]![id]
    const { claim: _claim, ...item } = r.item
    s.sessions[sessionId] = order([...list, item])
    return { result: { ok: true, item: viewOf(item, now) }, changed: [sessionId] }
  })
}

/** Hold one for sending: only the version the person saw, and only one device at a time. */
export async function claimSaved(sessionId: string, id: string, input: { version?: unknown; token?: unknown; messageId?: unknown }): Promise<SavedResult> {
  checkSid(sessionId); checkId(id)
  const token = typeof input.token === 'string' && TOKEN_RE.test(input.token) ? input.token : ''
  if (!token) throw new SavedMessageInputError('token is required')
  if (typeof input.version !== 'number') throw new SavedMessageInputError('version is required')
  if (input.messageId !== undefined && (typeof input.messageId !== 'string' || !MESSAGE_ID_RE.test(input.messageId))) {
    throw new SavedMessageInputError('Invalid messageId')
  }
  const messageId = input.messageId as string | undefined
  return mutate<SavedResult>((s, now) => {
    const m = find(s, sessionId, id)
    if (!m) return { result: GONE }
    // The holder again: its claim is renewed (a long send keeps it while it runs).
    if (m.claim?.token === token) { m.claim.at = now; return { result: { ok: true, item: viewOf(m, now) }, quiet: true } }
    if (liveClaim(m, now)) return { result: { ok: false, outcome: 'sending', message: 'It is being sent from another device', item: viewOf(m, now) } }
    if (input.version !== m.version) {
      return { result: { ok: false, outcome: 'changed', message: 'It was changed on another device: check the newer version', item: viewOf(m, now) } }
    }
    // One message id names one saved message: a send under it removes exactly that one.
    if (messageId && Object.values(s.sessions).some((list) => list.some((o) => o !== m && o.claim?.messageId === messageId))) {
      throw new SavedMessageInputError('messageId is already held by another saved message')
    }
    m.claim = { token, at: now, ...(messageId ? { messageId } : {}) }
    return { result: { ok: true, item: viewOf(m, now) }, changed: [sessionId] }
  })
}

/** The send was refused: it is saved again, as it was. */
export async function releaseSaved(sessionId: string, id: string, input: { token?: unknown }): Promise<SavedResult> {
  checkSid(sessionId); checkId(id)
  const token = typeof input.token === 'string' ? input.token : ''
  return mutate<SavedResult>((s, now) => {
    const m = find(s, sessionId, id)
    if (!m) return { result: GONE }
    if (m.claim?.token !== token) return { result: { ok: true, item: viewOf(m, now) } }
    delete m.claim
    return { result: { ok: true, item: viewOf(m, now) }, changed: [sessionId] }
  })
}

/** A session's id changed (a resume or an engine switch made a new one): its saved messages follow. */
export async function moveSaved(oldSessionId: string, newSessionId: string): Promise<number> {
  if (oldSessionId === newSessionId || !SID_RE.test(oldSessionId) || !SID_RE.test(newSessionId)) return 0
  return mutate<number>((s) => {
    const from = s.sessions[oldSessionId] ?? []
    // A delete still offered back follows too, so its Undo works under the new id.
    const gone = s.removed?.[oldSessionId]
    if (gone) { s.removed![newSessionId] = { ...(s.removed![newSessionId] ?? {}), ...gone }; delete s.removed![oldSessionId] }
    if (from.length === 0) return { result: 0, ...(gone ? { quiet: true } : {}) }
    const to = s.sessions[newSessionId] ?? []
    const ids = new Set(to.map((m) => m.id))
    s.sessions[newSessionId] = order([...to, ...from.filter((m) => !ids.has(m.id))])
    delete s.sessions[oldSessionId]
    log.session.info('saved messages moved with the session', { oldSessionId, newSessionId, count: from.length })
    return { result: from.length, changed: [oldSessionId, newSessionId] }
  })
}

export type SavedAction = 'saved' | 'saved.add' | 'saved.edit' | 'saved.delete' | 'saved.restore' | 'saved.claim' | 'saved.release'

/** The leader's answer to one saved-message request, the same shape as a relayed one. */
export async function runSavedAction(action: SavedAction, sessionId: string, p: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = String(p.savedId ?? '')
  let r: SavedResult
  switch (action) {
    case 'saved': return { items: await listSaved(sessionId) }
    case 'saved.add': r = await addSaved(sessionId, { text: p.text, images: p.images, clientId: p.clientId }); break
    case 'saved.edit': r = await editSaved(sessionId, id, { text: p.text, version: p.version }); break
    case 'saved.delete': r = await removeSaved(sessionId, id, { token: p.token }); break
    case 'saved.restore': r = await restoreSaved(sessionId, id); break
    case 'saved.claim': r = await claimSaved(sessionId, id, { version: p.version, token: p.token, messageId: p.messageId }); break
    case 'saved.release': r = await releaseSaved(sessionId, id, { token: p.token }); break
  }
  return r.ok ? { item: r.item } : { refused: { code: r.outcome, message: r.message }, ...(r.item ? { item: r.item } : {}) }
}


/**
 * A send that carried a saved message's claim (`savedClaim` on session:send) was accepted: the
 * saved one goes in the same request, so a lost answer or a failed removal afterwards can never
 * leave it saved as well as sent. Anything else (no claim, another device's claim) leaves it.
 */
export async function settleSentSaved(sessionId: string, claim: unknown): Promise<void> {
  const c = claim as { id?: unknown; token?: unknown } | null
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || typeof c.token !== 'string') return
  if (!SID_RE.test(sessionId) || !ID_RE.test(c.id) || !TOKEN_RE.test(c.token)) return
  const r = await removeSaved(sessionId, c.id, { token: c.token })
  if (!r.ok) log.session.warn('a sent saved message was not removed', { sessionId, id: c.id, outcome: r.outcome })
}

/**
 * A send under the client id `messageId` was accepted (a chat turn, a session message): the saved
 * message claimed for that id goes, whatever path the words took (a phone's own send queue
 * drained them later, a join into the running turn). The claim's id outlives its lapse, as its
 * token does; an edit since ends it, so new words are never taken. Never throws.
 */
export async function settleSavedByMessageId(messageId: unknown): Promise<void> {
  if (typeof messageId !== 'string' || !MESSAGE_ID_RE.test(messageId)) return
  try {
    const s0 = await readStore()
    const any = Object.values(s0.sessions).some((list) => list.some((m) => m.claim?.messageId === messageId))
    if (!any) return
    const gone = await mutate<number>((s) => {
      const changed: string[] = []
      for (const [sid, list] of Object.entries(s.sessions)) {
        const keep = list.filter((m) => m.claim?.messageId !== messageId)
        if (keep.length !== list.length) { s.sessions[sid] = keep; changed.push(sid) }
      }
      return { result: changed.length, changed }
    })
    if (gone) log.session.info('a saved message was sent under its message id and removed', { messageId })
  } catch (err) {
    log.session.warn('a sent saved message was not removed by its message id', { messageId, error: err instanceof Error ? err.message : String(err) })
  }
}

/**
 * Sessions whose records were deleted (session-tracker.ts deleteSessionRecords): their saved
 * messages go with them, and their Undo entries, so no saved words are left under an id no page
 * can open. A session that only changed id moves its messages first (moveSaved). Never throws.
 */
export async function dropSavedOf(sessionIds: readonly string[]): Promise<void> {
  const ids = sessionIds.filter((sid) => typeof sid === 'string' && SID_RE.test(sid))
  if (ids.length === 0) return
  try {
    const s0 = await readStore()
    if (!ids.some((sid) => s0.sessions[sid]?.length || s0.removed?.[sid])) return
    const n = await mutate<number>((s) => {
      let count = 0
      const changed: string[] = []
      for (const sid of ids) {
        const had = s.sessions[sid]?.length ?? 0
        if (had || s.removed?.[sid]) changed.push(sid)
        count += had
        delete s.sessions[sid]
        if (s.removed) delete s.removed[sid]
      }
      return { result: count, changed }
    })
    if (n) log.session.info('saved messages of deleted sessions removed', { sessionIds: ids, count: n })
  } catch (err) {
    log.session.warn('saved messages of deleted sessions were not removed', { sessionIds: ids, error: err instanceof Error ? err.message : String(err) })
  }
}
