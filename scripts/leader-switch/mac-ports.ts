/**
 * The port rules of a Mac rehearsal's plan (mac-dial.ts DialPlan): which ports a run may use on the Mac, the plan's range and its
 * fixed part below both computers' ephemeral ranges, the reverse rule (a port the Mac binds under this computer's number), and the
 * one loop that picks a free port. Split from mac-dial.ts; mac-dial.ts re-exports all of it.
 */
import { freePort } from '../lib/free-port.mjs'
import type { DialPlan } from './mac-dial.js'

/**
 * Whether a run may use `port` on the Mac at all: inside the plan's range, not the production's, not the control port. The one rule
 * of the agent's `tunnel` operation (validateTunnelSpec) and of every port the driver makes the Mac listen on (DialTransport.macListens).
 */
export const portAllowed = (p: DialPlan, port: number): boolean => Number.isInteger(port) && port >= p.range[0] && port <= p.range[1] && !p.never.includes(port) && port !== p.control

/**
 * Of the ports the run's processes listen on at a probe, those that are not the plan's: outside the range, or the production's. The
 * control port (the ssh master's own `-L` of the control tunnel) and `allowed` (the daemon's instance lock, runLockPort) are the
 * listeners of the run that are outside the range by design.
 */
export const portsOutsidePlan = (p: DialPlan, listening: readonly number[], allowed: readonly number[] = []): number[] => listening.filter((n) => n !== p.control && !allowed.includes(n) && !portAllowed(p, n))

/** Why `port` is not one a run may use on the Mac (the words of the agent's refusal), or null. */
export const portProblem = (p: DialPlan, port: number): string | null => (portAllowed(p, port) ? null : `port ${port} is outside the plan's range ${p.range.join(' to ')} or is the production's`)

/**
 * The lowest port of a plan: below every OS's ephemeral range a run meets (Linux 32768, macOS 49152), above the control port
 * (20000 to 29999) and the daemon's instance-lock port (17000 to 28999), so neither is ever inside the range.
 */
export const PLAN_FLOOR = 30000

/**
 * The range a plan holds: from PLAN_FLOOR (or lower, when an OS picks from lower) to the top of either computer's ephemeral
 * range. The world makes up ports on this computer (proxies, TLS fronts: listen(0)) and the Mac's daemon opens one of its own,
 * so the range holds both ephemeral ranges (2026-12-05: a fixed port 4822 below the range; and a Mac's daemon port above a
 * range that stopped at this computer's 60999 would have been the next). The part below both is fixedRange's.
 */
export const planRange = (here: readonly [number, number], mac: readonly [number, number]): [number, number] => [Math.min(PLAN_FLOOR, here[0], mac[0]), Math.max(here[1], mac[1])]

/**
 * The part of `range` below both computers' ephemeral ranges, or null when there is none: the fixed ports of a run come
 * from here (free-port.mjs's rule: a port picked inside an ephemeral range and bound later can be taken in between by any
 * outbound connection or listen(0) of that machine, and the server that binds it then dies with EADDRINUSE).
 */
export function fixedRange(range: readonly [number, number], here: readonly [number, number], mac: readonly [number, number]): [number, number] | null {
  const top = Math.min(here[0], mac[0], range[1] + 1) - 1
  return top >= range[0] ? [range[0], top] : null
}

/** The computers whose ephemeral range the plan's range does not hold, or whose range reaches into the plan's fixed part (each named), or none. */
export function rangeUncovered(range: readonly [number, number], eph: Record<string, readonly [number, number] | null>, fixed?: readonly [number, number]): string[] {
  return Object.entries(eph).flatMap(([who, r]) => (r === null ? [`${who}: its ephemeral port range is unknown`]
    : r[0] < range[0] || r[1] > range[1] ? [`${who}: its OS picks ports from ${r[0]} to ${r[1]}, outside the plan's range ${range.join(' to ')}`]
      : fixed && r[0] <= fixed[1] ? [`${who}: its OS picks ports from ${r[0]}, inside the plan's fixed ports ${fixed.join(' to ')}`] : []))
}

/**
 * The two fixed ports of a run: A's server (A's door for hosts, tunnelled to the Mac) and B's server (a listener on the Mac),
 * both picked free on this computer in the plan's fixed part (below both ephemeral ranges), and not a port the Mac's gate saw
 * listening (`avoid`) nor the self test's decoy. The driver never picks a port from anywhere else in a Mac run (the 4800 base
 * the other modes use is below every plan range).
 */
export async function pickServerPorts(p: DialPlan, avoid: ReadonlySet<number> = new Set(), pick: Pick = (range) => freePort({ range })): Promise<{ portA: number; portB: number }> {
  const portA = await pickFixedPort(p, avoid, pick, 'A')
  const portB = await pickFixedPort(p, new Set([...avoid, portA]), pick, 'B')
  return { portA, portB }
}

/**
 * Why `port` may not be reversed (the master's `-L` binds it on the Mac), or null: it must be one of the plan's fixed ports, the part
 * of the range below both computers' ephemeral ranges, as A's and B's servers and the decoy are. A port this computer's OS picked
 * (listen(0): its ephemeral range, which reaches into the Mac's from 49152) could be held on the Mac by then, or handed by the
 * Mac's OS to one of its own processes. A plan from before `fixed`: refused.
 */
export function reverseProblem(p: DialPlan, port: number): string | null {
  if (!p.fixed) return 'the plan has no fixed ports (below both computers\' ephemeral ranges): make the stage again'
  if (port < p.fixed[0] || port > p.fixed[1]) return `port ${port} is not one of the plan's fixed ports ${p.fixed.join(' to ')} (below both computers' ephemeral ranges): the Mac would bind a number its own OS may hand out`
  return null
}

/** How a free port of this computer is picked in a range (free-port.mjs; the tests give a list). */
export type Pick = (range: [number, number]) => Promise<number>

/**
 * A free port of this computer in `range` that `ok` takes (it may ask the other machine too), at most 200 picks: the one loop behind
 * A's and B's server ports, the reversed listeners of the Mac (pickFixedPort) and of the one-ssh shape (real-world.ts 1c).
 */
export async function pickFreeIn(range: [number, number], ok: (port: number) => boolean | Promise<boolean>, what: string, pick: Pick = (r) => freePort({ range: r })): Promise<number> {
  for (let tries = 0; tries < 200; tries++) {
    const port = await pick(range)
    if (port >= range[0] && port <= range[1] && await ok(port)) return port
  }
  throw new Error(`no free port for ${what} in ${range.join(' to ')}`)
}

/** A free port of this computer in the plan's fixed ports (below both ephemeral ranges), allowed by the plan, and none of `avoid`. */
export async function pickFixedPort(p: DialPlan, avoid: ReadonlySet<number>, pick: Pick = (range) => freePort({ range }), what = 'a listener'): Promise<number> {
  const fixed = p.fixed
  if (!fixed) throw new Error(`the plan has no fixed-port range (below both computers' ephemeral ranges): make the stage again`)
  return pickFreeIn(fixed, (port) => portAllowed(p, port) && port !== p.decoy && !avoid.has(port), `${what} in the plan's fixed ports (that the Mac does not hold)`, pick)
}

/**
 * The reversed listeners of a Mac run (real-world.ts 1b: the master's `-L` binds each on the Mac under this computer's number): each
 * a fixed port of the plan, once, none of `taken` (the ports the Mac's gate saw held, A's, B's, the decoy's). `picked`: each pick as
 * it is made, for the evidence.
 */
export function macReversePorts(p: DialPlan, taken: Set<number>, picked: (port: number, what: string) => void = () => {}, pick?: Pick): (what: string) => Promise<number> {
  return async (what) => {
    const port = await pickFixedPort(p, taken, pick)
    taken.add(port)
    picked(port, what)
    return port
  }
}

/** The first and last port of a machine's ephemeral range as Linux (`ip_local_port_range`) or macOS (`sysctl`) prints them, or null. */
export function parseEphemeralRange(text: string): [number, number] | null {
  const [lo, hi] = text.trim().split(/\s+/).map(Number)
  return Number.isInteger(lo) && Number.isInteger(hi) && lo! > 1024 && hi! >= lo! && hi! <= 65535 ? [lo!, hi!] : null
}

/**
 * The reversed listeners of the one-ssh shape (real-world.ts 1c: its `-R` binds each on the other machine under this computer's
 * number): from `range` (below both ephemeral ranges), each once, none of `taken`, and free there (`freeThere`: asked of the other
 * machine's loopback before the `-R` binds it).
 */
export function sshReversePorts(range: [number, number], taken: Set<number>, freeThere: (port: number) => Promise<boolean>, pick?: Pick): (what: string) => Promise<number> {
  return async (what) => {
    const port = await pickFreeIn(range, async (n) => !taken.has(n) && await freeThere(n), `${what} (a reverse tunnel's port)`, pick)
    taken.add(port)
    return port
  }
}
