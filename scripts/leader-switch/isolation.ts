/**
 * "Nobody can dial the candidate": the proofs of the Mac-shaped world on another machine (rehearsal (b), shape 'mac',
 * docs/reference/leader-switch.md, "A switch back to the Mac stays refused in this phase").
 *
 * A real Mac is behind a NAT: it dials out and nothing dials it but the old leader's server over its daemon route (the
 * copy link), which ends when that server stops. Rehearsal (b) puts that candidate (B) on a real machine, so what makes
 * it undialable is a fact of that machine and of the tunnels the run opens, and is checked from both ends:
 *
 *   inventory   every tunnel the run asked for: `-L` (this computer reaches B) only to B's daemon, `-R` (B reaches this
 *               computer) only to the ports a Mac dials (the companion's door and bridge, its git, the daemons of the
 *               other machines, the old leader's door for hosts), and none to a witness door the Mac cannot reach
 *   probe       on B's machine: nothing B's processes listen on answers a connection through any non-loopback address
 *               of that machine, and no port that must not be forwarded to B answers on its loopback either
 *   from here   this computer's own connect to B's server port is refused (B's API is reached through the agent only)
 *
 * Pure functions and one connect; machine-ops.ts runs the probe on B's machine (the `probeIsolation` operation).
 */
import net from 'node:net'
import os from 'node:os'

/** What one connect said: `open` is the only answer that counts as a dial that worked. */
export type DialResult = 'open' | 'refused' | 'timeout' | `error ${string}`

/** One TCP connect, bounded. */
export function tryConnect(host: string, port: number, timeoutMs = 2_000): Promise<DialResult> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port })
    const done = (r: DialResult) => { s.destroy(); resolve(r) }
    s.setTimeout(timeoutMs, () => done('timeout'))
    s.once('connect', () => done('open'))
    s.once('error', (err: NodeJS.ErrnoException) => done(err.code === 'ECONNREFUSED' ? 'refused' : `error ${err.code ?? err.message}`))
  })
}

/** This machine's addresses other than loopback (and IPv6 link-local, which needs a scope to be dialed). */
export function nonLoopbackAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.internal || a.address.startsWith('127.') || a.address === '::1' || /^fe80:/i.test(a.address)) continue
      out.push(a.address)
    }
  }
  return [...new Set(out)]
}

export interface ProbeResult {
  /** The addresses the connects went through. */
  addresses: string[]
  /** How many connects were made. */
  tried: number
  /** Every connect that opened (each one a failure): `<address>:<port>`. */
  opened: string[]
}

/**
 * Run ON the candidate's machine. Through each of its non-loopback addresses (or `addresses`, for a test), a connect to
 * each port its processes listen on: none may open (a listener on 127.0.0.1 answers no other address). And on
 * 127.0.0.1, a connect to each port nothing there may listen on (a witness door the Mac cannot reach is not tunnelled
 * to it): none may open.
 */
export async function probeIsolation(o: { listening: number[]; loopbackPorts: number[]; addresses?: string[]; timeoutMs?: number }): Promise<ProbeResult> {
  const addresses = o.addresses ?? nonLoopbackAddresses()
  const targets: Array<[string, number]> = [...addresses.flatMap((a) => o.listening.map((p): [string, number] => [a, p])), ...o.loopbackPorts.map((p): [string, number] => ['127.0.0.1', p])]
  const results = await Promise.all(targets.map(async ([host, port]) => ({ host, port, r: await tryConnect(host, port, o.timeoutMs) })))
  return { addresses, tried: targets.length, opened: results.filter((x) => x.r === 'open').map((x) => `${x.host.includes(':') ? `[${x.host}]` : x.host}:${x.port}`) }
}

/** What the run asked of the tunnels, as it was asked (real-world.ts records each call). */
export interface TunnelLog {
  /** Ports forwarded: this computer's 127.0.0.1:P reaches B's 127.0.0.1:P (`-L`). */
  forward: number[]
  /** Ports reversed: B's 127.0.0.1:P reaches this computer's (`-R`). */
  reverse: number[]
  /** The ports B's daemon published, first and each move (the only thing that may be forwarded). */
  daemonPorts: number[]
}

/** What the shape allows (remote-world.ts builds it from the ports of the world). */
export interface MacRemotePlan {
  /** Exactly the ports B may dial on this computer, each with what it is. */
  reverse: Array<{ port: number; what: string }>
  /** Ports that must never be tunnelled to B (either way): w-a's, w-b's and w-h's doors and fronts, B's own server. */
  forbidden: Array<{ port: number; what: string }>
}

/** Every way the tunnels differ from the plan; empty when they are exactly it. */
export function judgeTunnels(log: TunnelLog, plan: MacRemotePlan): string[] {
  const problems: string[] = []
  const daemon = new Set(log.daemonPorts)
  for (const p of new Set(log.forward)) if (!daemon.has(p)) problems.push(`a -L to ${p}, which is not a port of B's daemon (B's only inbound path is its daemon's)`)
  const want = new Map(plan.reverse.map((r) => [r.port, r.what]))
  const got = new Set(log.reverse)
  for (const p of got) if (!want.has(p)) problems.push(`a -R for ${p}, which a Mac does not dial`)
  for (const [p, what] of want) if (!got.has(p)) problems.push(`no -R for ${p} (${what})`)
  for (const f of plan.forbidden) {
    if (log.forward.includes(f.port)) problems.push(`${f.what} (${f.port}) is forwarded to B (-L)`)
    if (log.reverse.includes(f.port)) problems.push(`${f.what} (${f.port}) is reachable from B (-R)`)
  }
  return problems
}

/** A probe the run made, with when. */
export interface ProbeRecord { label: string; at: string; result: ProbeResult }

export interface IsolationVerdict { name: string; ok: boolean; detail: string }

/**
 * The checks of a run's end (leader-switch-rehearsal.ts prints them): the tunnels against the plan, every probe, and
 * this computer's own dial to B's server port (`dialHere`: null when it was not made, as in the fake transport, where
 * both machines are one loopback and B's server listens on this one).
 */
export function isolationVerdicts(o: { label: string; tunnels: TunnelLog; plan: MacRemotePlan; probes: ProbeRecord[]; bServerPort: number; dialHere: DialResult | null }): IsolationVerdict[] {
  const problems = judgeTunnels(o.tunnels, o.plan)
  const out: IsolationVerdict[] = [{
    name: `real: no tunnel into ${o.label} but its daemon's, and only the ports a Mac dials out to (tunnels.txt)`,
    ok: problems.length === 0,
    detail: problems.length ? problems.slice(0, 4).join(' | ') : `-L ${[...new Set(o.tunnels.forward)].join(',') || 'none'} (its daemon); -R ${[...new Set(o.tunnels.reverse)].map((p) => `${p} ${o.plan.reverse.find((r) => r.port === p)?.what ?? '?'}`).join(', ')}`,
  }]
  const opened = o.probes.flatMap((p) => p.result.opened.map((x) => `${x} (${p.label})`))
  out.push({
    name: `real: nothing ${o.label}'s processes listen on answers through its other addresses, and no door a Mac cannot reach answers on its loopback`,
    ok: o.probes.length >= 3 && opened.length === 0,
    detail: o.probes.length < 3 ? `${o.probes.length} probe(s) made, 3 wanted (after the setup, with the candidate leading, at the end)`
      : opened.length ? `opened: ${opened.slice(0, 4).join(' | ')}`
        : `${o.probes.length} probes, ${o.probes.reduce((n, p) => n + p.result.tried, 0)} connects, through ${[...new Set(o.probes.flatMap((p) => p.result.addresses))].join(', ') || 'no non-loopback address'}: none opened`,
  })
  if (o.dialHere !== null) {
    out.push({
      name: `real: a dial from this computer to ${o.label}'s server port ${o.bServerPort} is refused (its API is reached through the agent only)`,
      ok: o.dialHere !== 'open', detail: o.dialHere,
    })
  }
  return out
}
