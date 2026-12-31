/**
 * walnut-net's config as the daemon writes it (net-core.ts): the checks a configure
 * request passes, matching what walnut-net itself reads (native/walnut-net/src/config.rs),
 * where this host's net state lives, and which walnut-net executable runs.
 */
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import net from 'node:net'
import { netInstallName } from './net-binary.js'

export const NET_CONFIG_VERSION = 1
export const ID_RE = /^[0-9a-f]{64}$/
const NAME_MAX = 80
/** As many machines as the member list takes (core/net/net-store.ts), pods asleep too. */
export const MEMBERS_MAX = 1024
/** Phones on Walnut Connect one Walnut lists at most (native/walnut-net/src/web.rs). */
const PHONES_MAX = 64

export interface NetMember {
  id: string
  name: string
  accept: boolean
  addrs?: string[]
  /** Relays it was last seen on: it is reached there until it moves to this host's choice. */
  relays?: string[]
}

/** A phone on Walnut Connect: it may reach this host's Walnut server's connect door, never the daemon. */
export interface NetPhone {
  id: string
  name: string
}

export interface NetConfigureRequest {
  enabled?: unknown
  /** `custom` (the relays listed: the user's own), `public` (iroh's public relays and lookup), `none`. */
  relayMode?: unknown
  relays?: unknown
  relayRoots?: unknown
  members?: unknown
  /** Walnut Connect (capability net-web-v1): the paired phones, and the server's connect door (a unix socket). */
  phones?: unknown
  webSocket?: unknown
  /** The experiment net_survives_restart as the leader has it (capability net-adopt-v1); not written to walnut-net's config. */
  survivesRestart?: unknown
  /**
   * With `enabled: false` (capability net-off-if-v1): only while config.json still reads as this hash
   * says (netConfigTextHash), checked in the daemon's own configure queue right before the off, so a
   * list another Walnut sent meanwhile is never the one turned off. Else nothing is done: `kept: true`.
   */
  onlyIf?: unknown
}

/** What `onlyIf` names a config.json by. */
export function netConfigTextHash(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

export type ParsedNetConfig = {
  relayMode?: 'public' | 'none'
  relays: string[]
  relayRoots: string[]
  members: NetMember[]
  phones?: NetPhone[]
  webSocket?: string
}

export type NetRelayMode = 'custom' | 'public' | 'none'

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null
}

/** `1.2.3.4:5` or `[::1]:5`, as Rust's SocketAddr reads it. */
export function socketAddr(a: unknown): boolean {
  if (typeof a !== 'string' || a.length > 64) return false
  const m = /^(?:\[([0-9a-fA-F:.]+)\]|(\d{1,3}(?:\.\d{1,3}){3})):(\d{1,5})$/.exec(a)
  if (!m) return false
  const port = Number(m[3])
  if (port < 1 || port > 65535) return false
  return m[1] ? net.isIPv6(m[1]) : net.isIPv4(m[2])
}

/** Validate a configure request into walnut-net's config fields. Throws on anything off. */
export function parseNetConfig(req: NetConfigureRequest): ParsedNetConfig {
  // The same rules walnut-net applies when it reads the file (config.rs): a config it would
  // refuse is refused here, before it replaces one that works.
  const httpOk = process.env.WALNUT_NET_ALLOW_HTTP_RELAY === '1'
  const mode = req.relayMode === undefined || req.relayMode === null ? null : req.relayMode
  if (mode !== null && mode !== 'custom' && mode !== 'public' && mode !== 'none') throw new Error(`relayMode ${String(mode).slice(0, 20)} is not custom, public or none`)
  const relays = Array.isArray(req.relays) ? req.relays : []
  if ((mode === 'public' || mode === 'none') && (relays.length || (Array.isArray(req.relayRoots) && req.relayRoots.length))) {
    throw new Error(`relayMode ${mode} takes no relays or relayRoots`)
  }
  const checkRelay = (r: unknown): void => {
    if (typeof r !== 'string' || !/^https?:\/\/[^\s]+$/.test(r) || r.length > 512) throw new Error(`bad relay URL ${String(r).slice(0, 80)}`)
    if (!r.startsWith('https://') && !httpOk) throw new Error(`relay ${r.slice(0, 80)} is not https`)
  }
  for (const r of relays) checkRelay(r)
  const roots = Array.isArray(req.relayRoots) ? req.relayRoots : []
  for (const c of roots) {
    if (typeof c !== 'string' || !c.includes('-----BEGIN CERTIFICATE-----') || c.length > 16_384) throw new Error('relayRoots: PEM certificates only')
  }
  const raw = Array.isArray(req.members) ? req.members : []
  if (raw.length > MEMBERS_MAX) throw new Error(`at most ${MEMBERS_MAX} members`)
  const seen = new Set<string>()
  const members: NetMember[] = raw.map((m) => {
    const o = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id.toLowerCase() : ''
    if (!ID_RE.test(id)) throw new Error(`bad member id ${String(o.id).slice(0, 80)}`)
    if (seen.has(id)) throw new Error(`member ${id} listed twice`)
    seen.add(id)
    const addrs = Array.isArray(o.addrs) ? o.addrs.slice(0, 16) : []
    for (const a of addrs) if (!socketAddr(a)) throw new Error(`member ${id}: bad address ${String(a).slice(0, 64)}`)
    const seenOn = Array.isArray(o.relays) ? o.relays.slice(0, 4) : []
    for (const r of seenOn) checkRelay(r)
    return { id, name: str(o.name, NAME_MAX) ?? '', accept: o.accept === true, ...(addrs.length ? { addrs } : {}), ...(seenOn.length ? { relays: seenOn as string[] } : {}) }
  })
  const phones = parsePhones(req.phones, seen)
  const webSocket = req.webSocket === undefined || req.webSocket === null ? undefined : req.webSocket
  if (webSocket !== undefined && (typeof webSocket !== 'string' || !path.isAbsolute(webSocket) || webSocket.length > 200 || webSocket.includes('\0'))) {
    throw new Error('webSocket: an absolute path to a unix socket')
  }
  // `custom` is written as no field at all: the config of the user's own relay reads the same
  // as it did before relay modes, so walnut-net is not restarted for it. Walnut Connect's fields
  // the same: absent unless a phone is listed, so a Walnut that never paired one writes the file
  // it always wrote.
  return {
    ...(mode === 'public' || mode === 'none' ? { relayMode: mode } : {}), relays: relays as string[], relayRoots: roots as string[], members,
    ...(phones.length && webSocket ? { phones, webSocket } : {}),
  }
}

/** The phones of a configure request; `members` holds the member ids already seen (a phone is never one). */
function parsePhones(raw: unknown, members: ReadonlySet<string>): NetPhone[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error('phones: a list')
  if (raw.length > PHONES_MAX) throw new Error(`at most ${PHONES_MAX} phones`)
  const seen = new Set<string>()
  const out: NetPhone[] = []
  for (const p of raw) {
    const o = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id.toLowerCase() : ''
    if (!ID_RE.test(id)) throw new Error(`bad phone id ${String(o.id).slice(0, 80)}`)
    // A phone whose id is a member's, or listed twice, is left out (walnut-net does the same,
    // config.rs phone_map): one bad device record never stops the host network's config.
    if (seen.has(id) || members.has(id)) continue
    seen.add(id)
    out.push({ id, name: str(o.name, NAME_MAX) ?? '' })
  }
  return out
}

/** Where this server keeps what walnut-net's config names: its key, its port file, its control socket. */
export interface NetOwnPaths { keyFile: string; portFile: string; control: string }

/** The config's fields that are places on this machine, the server's own word and never the leader's. */
const ownPathFields = (at: NetOwnPaths) => ({ key: at.keyFile, daemonPortFile: at.portFile, control: at.control })

/**
 * A config.json written by an earlier start, naming this server's places as they are now; null when
 * it does already, or names no port file (no server wrote it). The runtime dir moves at a reboot (lib/daemon-dir.ts
 * serviceStartDir), and nothing else would tell walnut-net: it is configured by the leader, over a
 * link that goes through the port file it no longer finds.
 */
export function netConfigTextHere(text: string, at: NetOwnPaths): string | null {
  let cfg: unknown
  try { cfg = JSON.parse(text) } catch { return null }
  if (typeof (cfg as { daemonPortFile?: unknown } | null)?.daemonPortFile !== 'string') return null
  const own = ownPathFields(at)
  if (Object.entries(own).every(([field, place]) => (cfg as Record<string, unknown>)[field] === place)) return null
  return JSON.stringify({ ...(cfg as object), ...own }, null, 2) + '\n'
}

/** The text of walnut-net's config.json for a checked request: the one rule every writer of it follows. */
export function netConfigFileText(parsed: ParsedNetConfig, at: NetOwnPaths & { self: string }): string {
  const own = ownPathFields(at)
  const cfg = {
    version: NET_CONFIG_VERSION, key: own.key, ...parsed,
    // A member never lists this host itself, nor is this host one of its phones.
    members: parsed.members.filter((m) => m.id !== at.self),
    ...(parsed.phones ? { phones: parsed.phones.filter((p) => p.id !== at.self) } : {}),
    daemonPortFile: own.daemonPortFile, control: own.control,
  }
  return JSON.stringify(cfg, null, 2) + '\n'
}

/**
 * This host's net state dir. ONE per account for the account's own daemon, whichever
 * way it runs (the login service, or the daemon a server or an SSH connect started):
 * the key is the machine's identity on the network, and a second key would cut the
 * machine off from every member that knows the first. A daemon in any other dir (a
 * test's, the companion's tunnel daemon) keeps its own beside it.
 *
 * A later Walnut's service set (service-set.ts, `setId` 16 hex) is another network identity
 * on the same machine: its own dir inside the set, `~/.open-walnut-host/walnuts/<id16>/net`,
 * so its own key, address, config, control socket and UDP port (walnut-net keeps the port
 * beside its key). The default set's dir never changes, and the two never touch each other.
 */
export function netStateDir(opts: { serviceStateDir?: string | null; prodDaemon: boolean; daemonDir: string; home?: string; setId?: string }): string {
  return netStateDirOf({ ...opts, home: opts.home ?? os.homedir(), join: path.join })
}

/**
 * netStateDir's rule with its path join handed in: the source daemon twin inlines this
 * one (`__NET_STATE_DIR_OF__`), so its body references nothing at module scope.
 */
export function netStateDirOf(opts: { serviceStateDir?: string | null; prodDaemon: boolean; daemonDir: string; home: string; setId?: string; join: (...parts: string[]) => string }): string {
  // A service set's own identity (service-set.ts serviceSetBase(home, id)/net); only a service runs in a set.
  if (opts.serviceStateDir && opts.setId && /^[0-9a-f]{16}$/.test(opts.setId)) return opts.join(opts.home, '.open-walnut-host', 'walnuts', opts.setId, 'net')
  // Never XDG_STATE_HOME: a daemon a shell started may have it and the login service not,
  // and two paths would be two keys for one machine.
  if (opts.serviceStateDir || opts.prodDaemon) return opts.join(opts.home, '.local', 'state', 'open-walnut', 'net')
  return opts.join(opts.daemonDir, 'net')
}

/**
 * walnut-net's environment: this server's own, with `WALNUT_NET_CC=cubic` when it names no
 * congestion controller. walnut-net 0.3.1 ran BBR on every path unless told otherwise, and BBR
 * collapses on a relayed path whose round trip grows with the relay's queues (host-network.md,
 * "A slow or changing network"); this keeps Cubic on a host that still runs 0.3.1, the older
 * download it runs while a newer one comes in. A controller the user named is passed on as it is.
 * Cubic is also walnut-net's own default from 0.3.2: this can go once no host runs 0.3.1.
 */
export function netChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return env.WALNUT_NET_CC?.trim() ? env : { ...env, WALNUT_NET_CC: 'cubic' }
}

/** The walnut-net executable for this install: $WALNUT_NET_BIN, else beside the daemon, else none. */
export function resolveNetBinary(opts: { env?: NodeJS.ProcessEnv; dirs: string[] }): string | null {
  const env = opts.env ?? process.env
  const runs = (f: string) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile() } catch { return false } }
  if (env.WALNUT_NET_BIN) return path.isAbsolute(env.WALNUT_NET_BIN) && runs(env.WALNUT_NET_BIN) ? env.WALNUT_NET_BIN : null
  const name = `walnut-net-${process.platform}-${process.arch}`
  for (const d of opts.dirs) {
    for (const f of [path.join(d, 'walnut-net'), path.join(d, name), path.join(d, netInstallName())]) if (runs(f)) return f
  }
  return null
}

/** The downloaded versions in `dir` (`walnut-net-<x.y.z>`), newest first. */
function downloadedVersions(dir: string): Array<{ file: string; v: number[] }> {
  let names: string[]
  try { names = fs.readdirSync(dir) } catch { return [] }
  const out: Array<{ file: string; v: number[] }> = []
  for (const n of names) {
    const m = /^walnut-net-(\d+)\.(\d+)\.(\d+)$/.exec(n)
    if (m) out.push({ file: path.join(dir, n), v: [Number(m[1]), Number(m[2]), Number(m[3])] })
  }
  return out.sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2])
}

/**
 * An older download in `dir`, run while this version downloads: a joined machine whose
 * daemon moved to a new walnut-net version stays on the network meanwhile.
 */
export function previousNetBinary(dir: string): string | null {
  const current = path.join(dir, netInstallName())
  for (const { file } of downloadedVersions(dir)) {
    if (file === current) continue
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file } catch { /* not runnable */ }
  }
  return null
}

/** Once this version runs: keep it and the newest older one (what a downgrade runs), remove the rest. */
export function pruneNetBinaries(dir: string): void {
  const current = path.join(dir, netInstallName())
  const older = downloadedVersions(dir).filter((d) => d.file !== current)
  for (const { file } of older.slice(1)) { try { fs.rmSync(file, { force: true }) } catch { /* best effort */ } }
}
