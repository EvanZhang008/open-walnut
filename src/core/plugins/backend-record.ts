/**
 * The leader's durable record of the plugin backends it left to another machine (the experiment
 * plugin_backend_on_host): `cache/plugin-backend-record.json`, leader data that moves with the home.
 *
 *   - `heldAt`: the first time this leader held the plugin because that machine ran it. From then on
 *     every outward send of the plugin, on that machine or here, goes through the leader's ledger
 *     under the same op key (outward-send.ts), so a send counted on one machine is never made on the
 *     other, even after the placement ends or the experiment is turned off.
 *   - `wroteSecretAt`: the first time that machine's report said the plugin's sign-in changed there
 *     (another value than the handed-over one; a renewal is not: credential-overlay.ts). From then
 *     on this leader never runs the plugin itself (not while that machine is away, not on a plugin
 *     error, not with the experiment off, not after a restart): this machine's copy of its
 *     credentials is older, and carrying the newer one over is the person's own decision. Only the
 *     person signing it in here again lifts it (`noteBackendSignedInHere`, through
 *     POST /api/plugin-runtime/<id>/backend/sign-in-here).
 *   - `signedInHereAt` / `signedInHereBy`: the last time that hold was lifted, and who lifted it (the
 *     route's `by`: a person, a task's session, an agent; web/routes/changed-by.ts).
 *
 * Read once into memory (a small file) and written through on every change; nothing in it is a
 * credential, only plugin ids, host keys and times. With the experiment never turned on the file
 * never exists and every answer is null, as before.
 */
import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { writeDurableJson } from '../../lib/durable-json.js'
import { wroteSecretHoldWords } from './backend-placement.js'

export interface BackendRecordEntry {
  /** The machine it ran on for this leader (its host key). */
  host: string
  heldAt: string
  /** When that machine's report first said it wrote a credential of its own there. */
  wroteSecretAt?: string
  /** The last time that hold was lifted here (noteBackendSignedInHere), and who lifted it. */
  signedInHereAt?: string
  signedInHereBy?: string
}

type Record_ = Record<string, BackendRecordEntry>

let cache: { home: string; entries: Record_ } | null = null

export function backendRecordFile(home: string = WALNUT_HOME): string {
  return path.join(home, 'cache', 'plugin-backend-record.json')
}

function entriesOf(home: string): Record_ {
  if (cache?.home === home) return cache.entries
  let entries: Record_ = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(backendRecordFile(home), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [id, e] of Object.entries(parsed as Record<string, unknown>)) {
        const v = e as Partial<BackendRecordEntry> | null
        if (v && typeof v.host === 'string' && typeof v.heldAt === 'string') {
          entries[id] = {
            host: v.host, heldAt: v.heldAt,
            ...(typeof v.wroteSecretAt === 'string' ? { wroteSecretAt: v.wroteSecretAt } : {}),
            ...(typeof v.signedInHereAt === 'string' ? { signedInHereAt: v.signedInHereAt } : {}),
            ...(typeof v.signedInHereBy === 'string' ? { signedInHereBy: v.signedInHereBy } : {}),
          }
        }
      }
    }
  } catch { entries = {} }
  cache = { home, entries }
  return entries
}

function save(home: string, entries: Record_): void {
  writeDurableJson(backendRecordFile(home), entries)
  cache = { home, entries }
}

/** What the record says of `pluginId`, or null. */
export function backendRecordOf(pluginId: string, home: string = WALNUT_HOME): BackendRecordEntry | null {
  return entriesOf(home)[pluginId] ?? null
}

/** Whether this leader ever held `pluginId` for another machine: its sends go through the ledger for good. */
export function backendPlacedEver(pluginId: string, home: string = WALNUT_HOME): boolean {
  return backendRecordOf(pluginId, home) !== null
}

/** Whether the record names any plugin: this leader once held one for another machine. */
export function backendRecordNamesAny(home: string = WALNUT_HOME): boolean {
  return Object.keys(entriesOf(home)).length > 0
}

/** The machine where `pluginId` wrote a credential of its own, as its report said, or null. */
export function backendWroteSecretOn(pluginId: string, home: string = WALNUT_HOME): string | null {
  const e = backendRecordOf(pluginId, home)
  return e?.wroteSecretAt ? e.host : null
}

/** The leader holds `pluginId` because `host` runs it: kept from the first time. */
export function noteBackendHeld(pluginId: string, host: string, home: string = WALNUT_HOME): void {
  const entries = { ...entriesOf(home) }
  const e = entries[pluginId]
  if (e && e.host === host) return
  // Held for another machine now: a credential written on the first one still stands.
  if (e?.wroteSecretAt) return
  entries[pluginId] = { host, heldAt: new Date().toISOString() }
  save(home, entries)
}

/** `host`'s report says `pluginId` wrote a credential of its own there. */
export function noteBackendWroteSecret(pluginId: string, host: string, home: string = WALNUT_HOME): void {
  const entries = { ...entriesOf(home) }
  const e = entries[pluginId]
  if (e?.wroteSecretAt) return
  const now = new Date().toISOString()
  entries[pluginId] = { host, heldAt: e?.heldAt ?? now, wroteSecretAt: now }
  save(home, entries)
}

/**
 * The person signed `pluginId` in here again (POST /api/plugin-runtime/<id>/backend/sign-in-here),
 * as `by` says who asked: the leader may run it itself again, with its own sign-in. The record keeps
 * when and by whom.
 */
export function noteBackendSignedInHere(pluginId: string, by: string, home: string = WALNUT_HOME): void {
  const e = entriesOf(home)[pluginId]
  if (!e?.wroteSecretAt) return
  const { wroteSecretAt: _gone, ...rest } = e
  save(home, { ...entriesOf(home), [pluginId]: { ...rest, signedInHereAt: new Date().toISOString(), signedInHereBy: by.slice(0, 200) } })
}

/** The hold the record keeps even with no runner (the experiment off): null when there is none. */
export function recordHold(pluginId: string, home?: string): { why: string; host: string } | null {
  const host = backendWroteSecretOn(pluginId, home)
  return host ? { why: wroteSecretHoldWords(host), host } : null
}

/** Tests: read the file again. */
export function _forgetBackendRecordForTesting(): void {
  cache = null
}
