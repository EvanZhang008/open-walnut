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
 *   from here   this computer's own connect to B's server port is refused each time the probe runs (B's API is reached
 *               through the agent only)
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
  /** Every connect that ended in neither a refusal nor a timeout (no descriptor, no route): it proves nothing, so it fails the check. */
  inconclusive: string[]
  /**
   * On a Mac no connect goes through its own LAN addresses (it could raise the Local Network dialog): the listeners of the run's
   * processes are read instead (`lsof`), and how many were read is here. Each one not on loopback is in `opened`.
   */
  inspected?: number
}

/**
 * Run ON the candidate's machine. Through each of its non-loopback addresses (or `addresses`, for a test), a connect to
 * each port its processes listen on: none may open (a listener on 127.0.0.1 answers no other address). And on
 * 127.0.0.1, a connect to each port nothing there may listen on (a witness door the Mac cannot reach is not tunnelled
 * to it): none may open.
 */
export async function probeIsolation(o: { listening: number[]; loopbackPorts: number[]; addresses?: string[]; inspect?: string[]; timeoutMs?: number }): Promise<ProbeResult> {
  const addresses = o.addresses ?? nonLoopbackAddresses()
  const targets: Array<[string, number]> = [...addresses.flatMap((a) => o.listening.map((p): [string, number] => [a, p])), ...o.loopbackPorts.map((p): [string, number] => ['127.0.0.1', p])]
  // A bounded number at a time: a long list must not run the machine out of descriptors and call that an answer.
  const results: Array<{ host: string; port: number; r: DialResult }> = []
  for (let i = 0; i < targets.length; i += 32) {
    results.push(...await Promise.all(targets.slice(i, i + 32).map(async ([host, port]) => ({ host, port, r: await tryConnect(host, port, o.timeoutMs) }))))
  }
  const at = (x: { host: string; port: number }) => `${x.host.includes(':') ? `[${x.host}]` : x.host}:${x.port}`
  const loop = /^(127\.\d+\.\d+\.\d+|\[::1\]|\[::ffff:127\.\d+\.\d+\.\d+\]):\d+$/
  return {
    addresses, tried: targets.length,
    opened: [...results.filter((x) => x.r === 'open').map(at), ...(o.inspect ?? []).filter((a) => !loop.test(a)).map((a) => `${a} (a listener, not on loopback)`)],
    inconclusive: results.filter((x) => x.r !== 'open' && x.r !== 'refused' && x.r !== 'timeout').map((x) => `${at(x)} (${x.r})`),
    ...(o.inspect ? { inspected: o.inspect.length } : {}),
  }
}

/** What the run asked of the tunnels, as it was asked (real-world.ts records each call). */
export interface TunnelLog {
  /** Ports forwarded: this computer's 127.0.0.1:P reaches B's 127.0.0.1:P (`-L`). */
  forward: number[]
  /** Ports reversed: B's 127.0.0.1:P reaches this computer's (`-R`). */
  reverse: number[]
  /** The ports B's daemon published, first and each move (the only thing that may be forwarded). */
  daemonPorts: number[]
  /** Each forward: B's port, and the port of this computer that reaches it (`here`: the forward's own pick, never `port`). */
  local?: Array<{ port: number; here: number }>
  /** The lowest port either computer's OS hands out (the lower of the two ephemeral ranges' starts), or null when unknown. */
  belowEphemeral?: number | null
}

/**
 * Every port one computer chose that a tunnel binds under the same number on the other (run c509f8: B's daemon took 53092 on the
 * Mac by its listen(0), and the relay for it at 53092 on clouddev found that number held there). A forward must listen here at its
 * own pick, or at the same number only below both ephemeral ranges (a port the run chose, B's server of the one-ssh shape); a
 * reverse binds this computer's number on B, so it must be below both ephemeral ranges (the Mac: the plan's fixed ports). Empty
 * when none is.
 */
export function judgeSameNumber(log: TunnelLog): string[] {
  const problems: string[] = []
  const low = log.belowEphemeral ?? null
  const local = log.local ?? []
  const safe = (p: number) => low !== null && p < low
  for (const p of new Set(log.forward)) {
    const e = local.filter((x) => x.port === p)
    if (!e.length) problems.push(`forward ${p}: no port of this computer is recorded for it (the forward may listen here under B's own number)`)
    for (const x of e) if (x.here === p && !safe(p)) problems.push(`forward ${p}: listens here under B's own number ${p}, inside an ephemeral range (from ${low ?? 'unknown'})`)
  }
  for (const p of new Set(log.reverse)) if (!safe(p)) problems.push(`reverse ${p}: B binds this computer's number ${p}, which is not below both ephemeral ranges (from ${low ?? 'unknown'})`)
  return problems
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

/**
 * A probe the run made, with when, and (over a real transport only: null where both machines are one loopback) this
 * computer's own connect to B's server port at the same moment.
 */
export interface ProbeRecord {
  label: string; at: string; result: ProbeResult; dialHere: DialResult | null
  /** A Mac behind a NAT: this computer's connects to the machine's own addresses on the ports B listens on (each must be refused or time out), or null. */
  nat?: { tried: number; open: string[]; results: string[] } | null
  /** A Mac that dials in: the ports a process of the run listened on at the probe that are not inside the plan's range (none: all inside); absent on any other transport. */
  outsidePlan?: number[]
}

export interface IsolationVerdict { name: string; ok: boolean; detail: string }

/**
 * The checks of a run's end (leader-switch-rehearsal.ts prints them): the tunnels against the plan, every probe, and
 * this computer's own dials to B's server port. `real`: a real transport (ssh), where the probe must have used at least
 * one non-loopback address of B's machine and every probe made a dial from here; in the fake transport both machines are
 * one loopback, the dials are not made, and the doors a Mac cannot reach are not probed.
 */
export function isolationVerdicts(o: { label: string; real: boolean; tunnels: TunnelLog; plan: MacRemotePlan; probes: ProbeRecord[]; bServerPort: number }): IsolationVerdict[] {
  const problems = judgeTunnels(o.tunnels, o.plan)
  const out: IsolationVerdict[] = [{
    name: `real: no tunnel into ${o.label} but its daemon's, and only the ports a Mac dials out to (tunnels.txt)`,
    ok: problems.length === 0,
    detail: problems.length ? problems.slice(0, 4).join(' | ') : `-L ${[...new Set(o.tunnels.forward)].join(',') || 'none'} (its daemon); -R ${[...new Set(o.tunnels.reverse)].map((p) => `${p} ${o.plan.reverse.find((r) => r.port === p)?.what ?? '?'}`).join(', ')}`,
  }]
  const opened = o.probes.flatMap((p) => p.result.opened.map((x) => `${x} (${p.label})`))
  const unsure = o.probes.flatMap((p) => p.result.inconclusive.map((x) => `${x} (${p.label})`))
  // A probe through no address of the machine tried nothing of its main kind: green would mean nothing.
  const empty = o.real ? o.probes.filter((p) => p.result.inspected === undefined && (p.result.addresses.length === 0 || p.result.tried === 0)).map((p) => p.label) : []
  out.push({
    name: `real: nothing ${o.label}'s processes listen on answers through its other addresses, and no door a Mac cannot reach answers on its loopback`,
    ok: o.probes.length >= 3 && opened.length === 0 && unsure.length === 0 && empty.length === 0,
    detail: o.probes.length < 3 ? `${o.probes.length} probe(s) made, 3 wanted (after the setup, with the candidate leading, at the end)`
      : opened.length ? `opened (a port of another service, if the run found it free before it started): ${opened.slice(0, 4).join(' | ')}`
        : unsure.length ? `inconclusive: ${unsure.slice(0, 4).join(' | ')}`
          : empty.length ? `no address of the machine to connect through in: ${empty.join(', ')}`
            : `${o.probes.length} probes, ${o.probes.reduce((n, p) => n + p.result.tried, 0)} connects, through ${[...new Set(o.probes.flatMap((p) => p.result.addresses))].join(', ') || 'no non-loopback address'}: none opened`,
  })
  // A Mac that dials in: every port a process of the run listens on there is the plan's (the same rule the agent holds a tunnel to).
  const planned = o.probes.filter((p) => p.outsidePlan !== undefined)
  if (planned.length) {
    const outside = planned.flatMap((p) => p.outsidePlan!.map((n) => `${n} (${p.label})`))
    out.push({
      name: `real: every port a process of the run listens on ${o.label} is inside the plan's range and not the production's`,
      ok: outside.length === 0 && planned.length === o.probes.length,
      detail: outside.length ? `outside: ${outside.slice(0, 4).join(' | ')}` : `${planned.length} of ${o.probes.length} probes, all inside`,
    })
  }
  const nat = o.probes.filter((p) => p.nat)
  if (nat.length) {
    const open = nat.flatMap((p) => p.nat!.open.map((x) => `${x} (${p.label})`))
    out.push({
      name: `real: nothing dialed from this computer reaches ${o.label}'s own addresses on the ports B listens on (nat.txt, not in the repo)`,
      ok: nat.length === o.probes.length && open.length === 0,
      detail: open.length ? `opened: ${open.slice(0, 4).join(' | ')}` : `${nat.length} of ${o.probes.length} probes, ${nat.reduce((n, p) => n + p.nat!.tried, 0)} connects, none opened`,
    })
  }
  if (o.real) {
    const dials = o.probes.filter((p) => p.dialHere !== null)
    const bad = dials.filter((p) => p.dialHere === 'open')
    out.push({
      name: `real: a dial from this computer to ${o.label}'s server port ${o.bServerPort} is refused each time the probe ran (its API is reached through the agent only)`,
      ok: dials.length >= 3 && dials.length === o.probes.length && bad.length === 0,
      detail: bad.length ? `answered (${bad.map((p) => p.label).join(', ')})` : `${dials.length} of ${o.probes.length} probes made the dial: ${dials.map((p) => `${p.label} ${p.dialHere}`).join('; ')}`,
    })
  }
  return out
}

/**
 * judgeSameNumber as a check of its own, for every transport whose links bind a port (the Mac's, its fake, the one-ssh shape); null
 * for the pure fake (FakeTransport), whose links bind nothing: a forward there is B's own port on the one loopback, and no number is
 * read for the ephemeral ranges, so the check would fail on what is no tunnel at all.
 */
export function sameNumberVerdict(tunnels: TunnelLog, t: { tunnelsBind: boolean }): IsolationVerdict | null {
  if (!t.tunnelsBind) return null
  const same = judgeSameNumber(tunnels)
  return {
    name: 'real: no port one computer chose is bound under its number on the other (each forward listens here at its own pick; each reverse is below both ephemeral ranges) (tunnels.txt)',
    ok: same.length === 0,
    detail: same.length ? same.slice(0, 4).join(' | ') : `${(tunnels.local ?? []).map((x) => `forward ${x.port} here ${x.here}`).join(', ') || 'no forward'}; reverse ${[...new Set(tunnels.reverse)].join(',') || 'none'}, all below ${tunnels.belowEphemeral}`,
  }
}
