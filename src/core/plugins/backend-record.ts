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
 *   - `named`: the machines an installed plugin (one whose sends nothing counts) was named to and that
 *     have not yet confirmed they stopped it. A restart reads it back, so a handover waiting for a
 *     machine's confirmation is still waiting after it: the plugin is never run here (or elsewhere)
 *     while that machine may still run it (backend-handover-gate.ts).
 *   - `asks`: of those machines, the ones whose last report said they ask this leader before they
 *     start a plugin their lease stopped (`pluginBackendsAsksPlacement`). A restart reads it back, so a
 *     machine silent since before the restart may still be counted stopped by its lease; one not listed
 *     (an older build, or one that never reported to this version) is waited for (backend-handover-gate.ts).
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
  /** The machines it was named to that have not confirmed a stop yet (installed plugins only). */
  named?: string[]
  /** Machines whose last report said they ask before they start a plugin again (the placement ask). */
  asks?: string[]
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
            ...(Array.isArray(v.named) && v.named.length ? { named: v.named.filter((h): h is string => typeof h === 'string') } : {}),
            ...(Array.isArray(v.asks) && v.asks.length ? { asks: v.asks.filter((h): h is string => typeof h === 'string') } : {}),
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
  // A machine named the plugin before that has not confirmed a stop yet is still owed: it stays named.
  entries[pluginId] = { host, heldAt: new Date().toISOString(), ...(e?.named?.length ? { named: e.named } : {}), ...(e?.asks?.length ? { asks: e.asks } : {}) }
  save(home, entries)
}

/** `host`'s report says `pluginId` wrote a credential of its own there. */
export function noteBackendWroteSecret(pluginId: string, host: string, home: string = WALNUT_HOME): void {
  const entries = { ...entriesOf(home) }
  const e = entries[pluginId]
  if (e?.wroteSecretAt) return
  const now = new Date().toISOString()
  entries[pluginId] = { host, heldAt: e?.heldAt ?? now, wroteSecretAt: now, ...(e?.asks?.length ? { asks: e.asks } : {}) }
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

/** `host` was named `pluginId` (an installed plugin): until it confirms a stop, the leader never runs it. */
export function noteBackendNamed(pluginId: string, host: string, home: string = WALNUT_HOME): void {
  const entries = { ...entriesOf(home) }
  const e = entries[pluginId]
  if (e?.named?.includes(host)) return
  entries[pluginId] = { ...(e ?? { host, heldAt: new Date().toISOString() }), named: [...(e?.named ?? []), host] }
  save(home, entries)
}

/**
 * `host` confirmed it stopped `pluginId` (or its lease ran out): it is no longer owed. `forget`: it confirmed in its own
 * report (the clean end of a handover), so when nothing else is owed and no hold stands (a credential it wrote, a sign-in
 * lifted), the handover leaves nothing in the record: no entry, so the leader keeps no settle-only routes for it with the
 * experiment off (review round 3, N8). A machine that only ran out its lease keeps its entry: its late reports still settle.
 */
export function noteBackendStopConfirmed(pluginId: string, host: string, home: string = WALNUT_HOME, o: { forget?: boolean } = {}): void {
  const e = entriesOf(home)[pluginId]
  if (!e?.named?.includes(host)) return
  const { named: _was, ...rest } = e
  const left = e.named.filter((h) => h !== host)
  const entries = { ...entriesOf(home) }
  if (!left.length && o.forget && !e.wroteSecretAt && !e.signedInHereAt) delete entries[pluginId]
  else entries[pluginId] = left.length ? { ...rest, named: left } : rest
  save(home, entries)
}

/**
 * `host`'s report said whether it asks before it starts a plugin again: kept on every plugin named to it (or taken off all
 * of them), so a restart still knows. Written only on a change.
 */
export function noteBackendHostAsks(host: string, asks: boolean, home: string = WALNUT_HOME): void {
  const entries = entriesOf(home)
  let changed = false
  const next: Record_ = {}
  for (const [id, e] of Object.entries(entries)) {
    const has = !!e.asks?.includes(host)
    if (asks && !has && e.named?.includes(host)) { next[id] = { ...e, asks: [...(e.asks ?? []), host].sort() }; changed = true; continue }
    if (!asks && has) {
      const left = e.asks!.filter((h) => h !== host)
      const { asks: _was, ...rest } = e
      next[id] = left.length ? { ...rest, asks: left } : rest
      changed = true
      continue
    }
    next[id] = e
  }
  if (changed) save(home, next)
}

/** Whether a report of `host` said it asks before it starts a plugin again, as the record keeps it. */
export function backendHostAsked(host: string, home: string = WALNUT_HOME): boolean {
  return Object.values(entriesOf(home)).some((e) => !!e.asks?.includes(host))
}

/** The machines each plugin was named to that have not confirmed a stop (read back after a restart). */
export function backendNamedUnconfirmed(home: string = WALNUT_HOME): Map<string, string[]> {
  return new Map(Object.entries(entriesOf(home)).filter(([, e]) => e.named?.length).map(([id, e]) => [id, [...e.named!]]))
}

/**
 * The hold the record keeps even with no runner (the experiment off): null when there is none. `there`: the plugin is placed
 * on that machine now (its words say it runs there); not, with no runner or none placed there.
 */
export function recordHold(pluginId: string, home?: string, there = false): { why: string; host: string } | null {
  const host = backendWroteSecretOn(pluginId, home)
  return host ? { why: wroteSecretHoldWords(host, there), host } : null
}

/** Tests: read the file again. */
export function _forgetBackendRecordForTesting(): void {
  cache = null
}
