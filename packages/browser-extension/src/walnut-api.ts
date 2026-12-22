/**
 * The extension's way to the Walnut server: its address and the device token a pairing code
 * bought and the vault session the master password bought, both in the extension's IndexedDB
 * (secret-store.ts), which content scripts cannot open, so a browser restart keeps the unlock
 * (bg-autolock.ts ends it at browser start unless the person keeps "Walnut's setting"). Runs in
 * the background only: a content script never holds either.
 *
 * Every call carries `Authorization: Bearer <device token>`: an extension's requests come
 * from its own origin, which Walnut never takes for this machine, so the token is what lets
 * them in. The master password never leaves the extension: it derives the password key with
 * WebCrypto and sends that (the server refuses a plain password over such a link).
 */
import { ext } from './ext'
import { secrets } from './secret-store'
import { clearPanelData } from './panel-data'
import { getSettings } from './settings'
import { derivePasswordKey, fromB64, toB64, type KdfParams } from '../../../src/core/vault/crypto'
import type { VaultItem, VaultItemInput, VaultItemSummary } from '../../../src/core/vault/types'
import { CALLER_HEADER, callerValue } from '../../../src/lib/caller-name'

/** How the extension names itself on each call, for Walnut's request log. */
const CALLER_NAME = callerValue('browser-extension')

export const DEFAULT_SERVER = 'http://localhost:3456'
const CLIENT = 'Walnut extension'

/** `device` is what Settings shows ("Walnut extension (Chrome on Mac)"), `deviceId` its record. */
export interface Connection { serverUrl: string; token: string; device: string; deviceId?: string }

export interface VaultStatus {
  setUp: boolean
  unlocked: boolean
  hasSecretKey: boolean
  kdf?: KdfParams
  itemCount?: number
  autoLockMinutes: number
  /** "Keep Passwords unlocked" in Walnut (src/core/vault/unlock-length.ts); absent from an older Walnut. */
  unlockFor?: 'idle' | '1h' | '12h' | '48h' | 'restart' | 'always'
  lockAfterIdleMinutes?: number | null
  waitMs: number
  /** The master password hint, shown on the locked view; absent when none (or from an older Walnut). */
  hint?: string
  /** Locked here while the person has Passwords unlocked on the computer Walnut runs on: api.join shares that unlock. */
  canJoin?: boolean
}

/** A vault refusal that means "locked here": the view shows the lock screen with its password field. */
export const LOCKED_CODES: ReadonlySet<string> = new Set(['vault_session_needed', 'vault_locked'])

export interface PasskeyMatch { itemId: string; title: string; credentialId: string; userName?: string; userDisplayName?: string; rpId: string; createdAt?: string }
export interface PasskeySummary { rpId: string; origin: string; userName?: string; userDisplayName?: string; rpName?: string; itemId?: string; itemTitle?: string; credentialId?: string }
export interface PasskeyBegun { id: string; challenge: string; expiresAt: string; summary: PasskeySummary }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly waitMs?: number) { super(message) }
}

/** This machine, or a Tailscale address (WireGuard carries it encrypted). */
export function privateHttpHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h)
  if (m && Number(m[1]) === 127) return true
  if (m && Number(m[1]) === 100 && Number(m[2]) >= 64 && Number(m[2]) <= 127) return true
  return /^fd7a:115c:a1e0:/.test(h)
}

/**
 * The Walnut address as an origin. Plain http only to this machine or over Tailscale: on any
 * other network it would carry the device token, the unlock and every password readable.
 */
export function cleanServerUrl(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '')
  const u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `http://${t}`)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('The Walnut address starts with http:// or https://')
  if (u.protocol === 'http:' && !privateHttpHost(u.hostname)) {
    throw new Error('Use https or a Tailscale address for a Walnut on another computer: plain http would send your passwords readable on the network.')
  }
  return u.origin
}

/** The key derivation the server asks for, held to the same floor the server holds itself to. */
export function checkKdf(kdf: KdfParams): void {
  if (kdf.name !== 'PBKDF2-SHA256' || !Number.isInteger(kdf.iterations) || kdf.iterations < 600_000 || kdf.iterations > 10_000_000) {
    throw new ApiError('Walnut asked for a weak key derivation: refusing to send anything derived from your password.', 0, 'bad_kdf')
  }
  if (fromB64(kdf.salt).length < 16) throw new ApiError('Walnut asked for a short salt: refusing.', 0, 'bad_kdf')
}

export async function connection(): Promise<Connection | null> {
  const c = await secrets.get<Connection>('connection').catch(() => undefined)
  return c && typeof c.serverUrl === 'string' && typeof c.token === 'string' ? c : null
}

// The token is in IndexedDB; storage.session's `vaultSession` holds only a mark (a time) that
// changes with it, which the background's and the frames' listeners follow, and which tells
// every page of the extension its copy here is stale.
let cachedSession: { token: string | null } | null = null
// Guarded: this module also loads in pages with no chrome.storage (the offscreen clipboard
// document is popup.html, whose script imports it), and a throw here would stop that page.
try { ext.storage?.onChanged?.addListener((changes, area) => { if (area === 'session' && 'vaultSession' in changes) cachedSession = null }) } catch { /* no storage here */ }

export async function vaultSession(): Promise<string | null> {
  if (cachedSession) return cachedSession.token
  let t = await secrets.get<string>('vaultSession').catch(() => undefined)
  const { vaultSession: mark } = await ext.storage.session.get('vaultSession')
  if (typeof mark === 'string') {
    // An older extension kept the token itself in storage.session: carried over once.
    if (typeof t !== 'string') { await secrets.set('vaultSession', mark).catch(() => undefined); t = mark }
    await ext.storage.session.set({ vaultSession: Date.now() })
  } else if (typeof t === 'string' && mark === undefined) {
    // A token with no mark is one a previous run of the browser left (storage.session empties when
    // the browser quits or the extension reloads): only "Walnut's setting" keeps it across that.
    if ((await getSettings()).autoLock === 'walnut') await ext.storage.session.set({ vaultSession: Date.now() })
    else { await secrets.delete('vaultSession').catch(() => undefined); t = undefined }
  }
  const token = typeof t === 'string' && t ? t : null
  cachedSession = { token }
  return token
}

async function setVaultSession(token: string | null): Promise<void> {
  cachedSession = { token }
  if (token) {
    // The mark first (a token never sits unmarked, which would read as a previous run's), and
    // again after, so every page's copy is dropped once the token is written.
    await ext.storage.session.set({ vaultSession: Date.now() })
    await secrets.set('vaultSession', token)
    await ext.storage.session.set({ vaultSession: Date.now() + 1 })
  } else {
    await secrets.delete('vaultSession').catch(() => undefined)
    await ext.storage.session.remove('vaultSession')
  }
}

/** `quiet`: a read the extension makes by itself, which never keeps the vault unlocked. */
export async function call<T>(method: string, path: string, body?: unknown, opts: { conn?: Connection; timeoutMs?: number; noAuth?: boolean; quiet?: boolean; noSession?: boolean } = {}): Promise<T> {
  const conn = opts.conn ?? await connection()
  if (!conn) throw new ApiError('The extension is not connected to Walnut yet.', 0, 'not_connected')
  const session = opts.noSession ? null : await vaultSession()
  let res: Response
  try {
    res = await fetch(`${conn.serverUrl}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        // Which program asks, for Walnut's request log (src/lib/caller-name.ts): a label only.
        [CALLER_HEADER]: CALLER_NAME,
        ...(opts.noAuth ? {} : { authorization: `Bearer ${conn.token}` }),
        ...(session ? { 'x-walnut-vault-session': session } : {}),
        ...(opts.quiet ? { 'x-walnut-vault-quiet': '1' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    })
  } catch (err) {
    throw new ApiError(`Walnut does not answer at ${conn.serverUrl}. Is it running?`, 0, 'unreachable')
  }
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) {
    const e = data.error
    const message = typeof e === 'string' ? e : (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string') ? (e as { message: string }).message : `Walnut answered ${res.status}`
    const code = typeof data.code === 'string' ? data.code : (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string') ? (e as { code: string }).code : undefined
    // The server ended this window's unlock (auto-lock, Lock all, a restart): forget it.
    if ((res.status === 401 && code === 'vault_session_needed') || (res.status === 423 && code === 'vault_locked')) await setVaultSession(null)
    // The token was removed in Settings: the extension is no longer connected.
    if (res.status === 401 && (code === 'not_paired' || code === 'token_refused')) await secrets.delete('connection').catch(() => undefined)
    throw new ApiError(message, res.status, code, typeof data.waitMs === 'number' ? data.waitMs : undefined)
  }
  return data as T
}

/** Trade a pairing code for a device token. A connection it replaces is removed from Walnut first. */
export async function pair(serverUrl: string, code: string): Promise<Connection> {
  const url = cleanServerUrl(serverUrl)
  const conn: Connection = { serverUrl: url, token: '', device: '' }
  const r = await call<{ token: string; name: string; deviceName?: string }>('POST', '/browser-pair', { code: code.trim().toUpperCase(), client: 'extension' }, { conn, noAuth: true })
  const done: Connection = { serverUrl: url, token: r.token, device: r.deviceName ?? r.name, deviceId: r.name }
  // Connecting again (the same Walnut or another): the old device and its token go, best effort.
  const old = await connection()
  if (old && old.deviceId !== done.deviceId) await removeDevice(old)
  // Another Walnut: the side panel keeps nothing of the one before (panel-data.ts).
  if (!old || old.serverUrl !== done.serverUrl) await clearPanelData().catch(() => undefined)
  await secrets.set('connection', done)
  await setVaultSession(null)
  return done
}

/** Forget the connection here only (Walnut already refused it). */
async function forgetConnection(): Promise<void> {
  await secrets.delete('connection').catch(() => undefined)
  await setVaultSession(null)
  // The side panel's copy of that Walnut's chat and tasks goes too, and an open panel closes its frames.
  await clearPanelData().catch(() => undefined)
}

/** Lock this browser's unlock and remove its device in Walnut (a device may remove itself, devices.ts). */
async function removeDevice(conn: Connection): Promise<void> {
  await call('POST', '/vault/lock', {}, { conn, timeoutMs: 5000 }).catch(() => undefined)
  if (conn.deviceId) {
    await fetch(`${conn.serverUrl}/api/devices/${encodeURIComponent(conn.deviceId)}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${conn.token}`, [CALLER_HEADER]: CALLER_NAME }, signal: AbortSignal.timeout(5000),
    }).catch(() => undefined)
  }
}

/** The person disconnects: lock, remove its device in Walnut (offline, Settings still lists it), forget it. */
export async function disconnect(): Promise<void> {
  const conn = await connection()
  // Agents first hear the browser is gone (also when removing the device fails offline).
  if (conn) await call('POST', '/browser/off', { why: 'disconnected' }, { conn, noSession: true, timeoutMs: 5000 }).catch(() => undefined)
  if (conn) await removeDevice(conn)
  await forgetConnection()
}

export const api = {
  status: () => call<VaultStatus>('GET', '/vault/status', undefined, { quiet: true }),

  async unlock(password: string, secretKey?: string): Promise<void> {
    for (let tries = 0; ; tries++) {
      const st = await api.status()
      if (!st.setUp) throw new ApiError('Passwords is not set up in Walnut yet: open Walnut, Passwords, to set it up.', 409, 'vault_not_set_up')
      if (!st.kdf) throw new ApiError('Walnut did not say how to derive the key.', 500)
      checkKdf(st.kdf)
      const passwordKey = toB64(await derivePasswordKey(password, st.kdf))
      try {
        const r = await call<{ session: { token: string } }>('POST', '/vault/unlock', {
          passwordKey, kdfSalt: st.kdf.salt, client: CLIENT, ...(secretKey ? { secretKey } : {}),
        }, { timeoutMs: 60_000 })
        await setVaultSession(r.session.token)
        return
      } catch (err) {
        if (tries === 0 && err instanceof ApiError && err.code === 'kdf_changed') continue
        throw err
      }
    }
  },

  /**
   * Share the unlock the person made on the computer Walnut runs on (POST /vault/join): a session
   * of this browser's own, no password. False when there is none to share (or Walnut is older).
   */
  async join(): Promise<boolean> {
    try {
      const r = await call<{ session: { token: string } }>('POST', '/vault/join', { client: CLIENT }, { noSession: true, timeoutMs: 8000 })
      await setVaultSession(r.session.token)
      return true
    } catch { return false }
  },

  /** Forget this browser's unlock without telling Walnut (Walnut already ended it). */
  forgetSession: () => setVaultSession(null),

  /** `everywhere`: the person's Lock, which locks Walnut's windows too; without it (an auto-lock) only this browser. */
  async lock(opts: { everywhere?: boolean } = {}): Promise<void> {
    try { await call('POST', '/vault/lock', opts.everywhere ? { everywhere: true } : {}) } catch { /* locked anyway */ }
    await setVaultSession(null)
  },

  /**
   * Is this extension still connected? A local GET with no Origin passes Walnut's own-machine
   * rule without its token, so only a write tells: the device report (POST /devices/self), which
   * a browser always sends with its Origin. A token removed in Settings is refused (401, call()
   * forgets it), and one Walnut no longer has a record for answers 404. Anything else (a 400
   * when Walnut could not read the token this time, a network error) keeps the connection.
   * The report carries the name Walnut gave at pairing: Walnut keeps a report whole, so one
   * without it would clear the name Settings shows.
   */
  async checkConnection(): Promise<void> {
    const conn = await connection()
    if (!conn) throw new ApiError('The extension is not connected to Walnut yet.', 0, 'not_connected')
    try {
      await call('POST', '/devices/self', { deviceName: conn.device, appVersion: ext.runtime.getManifest().version }, { conn, timeoutMs: 8000 })
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        await forgetConnection()
        throw new ApiError('Walnut no longer knows this browser: connect it again.', err.status, 'token_refused')
      }
      if (err instanceof ApiError && err.status === 401) throw err
      // Not a refusal: the popup goes on.
    }
  },

  // The summaries are read as the person browses: quiet, so browsing never keeps the vault open.
  items: () => call<{ items: VaultItemSummary[] }>('GET', '/vault/items', undefined, { quiet: true }).then((r) => r.items),
  /** `quiet`: read by the extension itself (comparing two saved logins), never a use of the unlock. */
  item: (id: string, quiet = false) => call<{ item: VaultItem }>('GET', `/vault/items/${encodeURIComponent(id)}`, undefined, { quiet }).then((r) => r.item),
  totp: (id: string) => call<{ code: string; remaining: number }>('GET', `/vault/items/${encodeURIComponent(id)}/totp`),
  create: (item: VaultItemInput) => call<{ item: VaultItem }>('POST', '/vault/items', { item }).then((r) => r.item),
  update: (id: string, item: VaultItemInput, expectedUpdatedAt?: string) =>
    call<{ item: VaultItem }>('PUT', `/vault/items/${encodeURIComponent(id)}`, { item, expectedUpdatedAt }).then((r) => r.item),
  used: (id: string) => call('POST', `/vault/items/${encodeURIComponent(id)}/used`, {}).catch(() => undefined),

  // Passkeys (src/web/routes/vault-passkeys-v1.ts): nothing is made or signed without the person's yes (begin, then approve).
  passkeyMatch: (b: { origin: string; rpId?: string; allow?: string[] }) => call<{ passkeys: PasskeyMatch[] }>('POST', '/vault/passkeys/match', b, { quiet: true }).then((r) => r.passkeys),
  passkeyBegin: (op: 'create' | 'get', request: Record<string, unknown>) => call<PasskeyBegun>('POST', '/vault/passkeys/begin', { op, request }),
  passkeyApprove: (id: string, proof: { assertion: Record<string, string> } | { passwordKey: string }) => call<Record<string, unknown>>('POST', '/vault/passkeys/approve', { id, ...proof }, { timeoutMs: 60_000 }),
  passkeyCancel: (id: string) => call('POST', '/vault/passkeys/cancel', { id }).catch(() => undefined),
  confirmKeys: () => call<{ keys: Array<{ id: string; name: string; createdAt: string }>; addWithoutPassword?: boolean }>('GET', '/vault/passkeys/confirm-keys', undefined, { quiet: true }),
  confirmEnrollBegin: () => call<{ id: string; challenge: string; userId: string; addWithoutPassword?: boolean }>('POST', '/vault/passkeys/confirm-keys/begin', {}),
  confirmEnroll: (b: Record<string, string>) => call<{ key: { id: string } }>('POST', '/vault/passkeys/confirm-keys', b, { timeoutMs: 60_000 }),
  /** The master password as the key Walnut checks (the same derivation as an unlock). */
  async passwordKey(password: string): Promise<string> {
    const st = await api.status()
    if (!st.kdf) throw new ApiError('Walnut did not say how to derive the key.', 500)
    checkKdf(st.kdf)
    return toB64(await derivePasswordKey(password, st.kdf))
  },
}
