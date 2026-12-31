/**
 * What a change of config.yaml means to the parts that set up every host. A pod that opens, sleeps or
 * goes writes its own row (`hosts.<alias>`) and where it was last seen (`net.where`), many times a minute
 * while a batch of them opens. A part that goes over every host at each write did its whole round for
 * each of those: with 170 hosts one minute of opening pods was 10,000 host passes (2026-12-31).
 */
import { isDeepStrictEqual } from 'node:util'
import { isPodRow } from './rows.js'

type Rows = Record<string, { pod?: unknown; endpoint?: unknown } | undefined>

const isController = (row: Rows[string]): boolean => (row?.pod as { controller?: unknown } | null | undefined)?.controller === true

const rowsOf = (config: object): Rows => ((config as { hosts?: unknown }).hosts ?? {}) as Rows

/** The host rows that are no pod's: a machine a person set up. */
export function rowsButPods<T extends { pod?: unknown }>(hosts: Record<string, T | undefined> | null | undefined): Record<string, T | undefined> {
  return Object.fromEntries(Object.entries(hosts ?? {}).filter(([, row]) => !isPodRow(row)))
}

/** What `net` keeps per machine, by its endpoint: where it was seen, who joined, who is being removed. */
const PER_MACHINE = ['where', 'joined', 'removing'] as const

/** `net` with only what it keeps of the machines in `rows`: an entry of any other names no host here. */
function netFor(net: unknown, rows: Rows): unknown {
  if (!net || typeof net !== 'object') return net
  const ours = new Set<unknown>(Object.values(rows).map((r) => r?.endpoint))
  const out: Record<string, unknown> = { ...(net as object) }
  for (const key of PER_MACHINE) {
    const kept = out[key]
    if (!kept || typeof kept !== 'object') continue
    const entries = (Array.isArray(kept) ? kept.map((id): [unknown, unknown] => [id, true]) : Object.entries(kept)).filter(([id]) => ours.has(id))
    // One left with nothing reads as the key gone: the last entry's writer takes the key out too.
    if (entries.length) out[key] = entries
    else delete out[key]
  }
  return out
}

/**
 * The aliases of the pods whose rows differ between two readings of the config (added, changed or gone)
 * when nothing else in it does ([]: the config is the same); null when anything else changed too, or
 * when one of them is a backend's controller (a long-lived machine, which may carry the tunnel).
 */
export function podsAloneChanged(before: object, after: object): string[] | null {
  if (before === after) return []
  const [was, now] = [before as Record<string, unknown>, after as Record<string, unknown>]
  const [a, b] = [rowsOf(before), rowsOf(after)]
  const [mine, theirs] = [rowsButPods(a), rowsButPods(b)]
  if (!isDeepStrictEqual(mine, theirs)) return null
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (key === 'hosts') continue
    const same = key === 'net' ? isDeepStrictEqual(netFor(was.net, mine), netFor(now.net, theirs)) : isDeepStrictEqual(was[key], now[key])
    if (!same) return null
  }
  const pods = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !Object.hasOwn(mine, key))
  const changed = pods.filter((key) => !isDeepStrictEqual(a[key], b[key]))
  return changed.some((key) => isController(a[key]) || isController(b[key])) ? null : changed
}
