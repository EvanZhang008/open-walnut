/**
 * The Mac's clock as the gate prints it (real/mac/gate.sh `tz`: `date +%z`, then the path /etc/localtime links to), and ps's lstart
 * (the Mac's local wall time) turned into the true UTC second by the zone's own rules (summer time included, whatever the season
 * the gate ran in). Only a gate that names its zone gives true UTC starts: the driver and S0 refuse any other (gateClockRefusal),
 * because the agent's snapshots are true UTC and a wall time read as UTC would make every long-running process look gone and back.
 * The fallback (the wall time read as UTC, printed as the Mac's local time) is for judging old evidence again only.
 */
import type { ProcRow } from './mac-proc.js'

/** One formatter per zone (Intl.DateTimeFormat is costly to make; a gate converts every ps row). */
const formatters = new Map<string, Intl.DateTimeFormat>()
const formatterOf = (zone: string): Intl.DateTimeFormat => {
  let f = formatters.get(zone)
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); formatters.set(zone, f) }
  return f
}

/** The offset (seconds east of UTC) of `zone` at the UTC second `t`. */
export function zoneOffsetAt(t: number, zone: string): number {
  const parts = Object.fromEntries(formatterOf(zone).formatToParts(new Date(t * 1000)).map((x) => [x.type, x.value]))
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)) / 1000 - t
}

/** The UTC second of a wall time in `zone` (`wall`: that wall time's fields read as UTC), by the zone's rules at that time. */
export function zonedWallToUtc(wall: number, zone: string): number {
  const first = wall - zoneOffsetAt(wall, zone)
  const off = zoneOffsetAt(first, zone)
  return wall - off
}

const validZone = (z: string): boolean => { try { formatterOf(z); return true } catch { return false } }

/** gate.sh's `tz` part: `+HHMM` or `-HHMM`, then the path /etc/localtime links to (`.../zoneinfo/<Area>/<City>`). */
export function parseTz(text: string): { offsetS: number | null; zone: string | null } {
  const [first, second] = text.split('\n').map((l) => l.trim())
  const m = /^([+-])(\d\d)(\d\d)$/.exec(first ?? '')
  const offsetS = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60) : null
  const z = /\/zoneinfo\/([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*)$/.exec(second ?? '')?.[1] ?? null
  return { offsetS, zone: z && validZone(z) ? z : null }
}

/**
 * The rows with their start as the true UTC second when the zone is known. parsePs read the lstart text with this computer's zone;
 * its wall fields are taken back from that zone and converted with the Mac's zone. Without a zone, the wall time read as UTC: an
 * offset alone is not used, since it is the offset of the gate's own moment, an hour off for a process started in the other season.
 */
export function rowsInUtc(rows: ProcRow[], tz: { offsetS: number | null; zone: string | null }): ProcRow[] {
  return rows.map((r) => {
    const d = new Date(r.start * 1000)
    const wall = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) / 1000
    return { ...r, start: tz.zone ? zonedWallToUtc(wall, tz.zone) : wall }
  })
}

/**
 * Why a gate cannot be the "before" of a run, or null: its process starts are true UTC only with the Mac's zone (gate.sh's `tz`
 * part, its second line). An older gate.sh (no `tz` part) or one with the offset alone is refused: regenerate the stage and run
 * the gate again. So is one whose shell offset is not the zone's at the gate's moment (zoneMismatch). The judge of old evidence does not ask this (its fallback prints the starts as the Mac's local time).
 */
export function gateClockRefusal(g: { tz: { offsetS: number | null; zone: string | null }; startsUtc: boolean; nowMs: number }): string | null {
  if (g.startsUtc && g.tz.zone) return zoneMismatch(g.tz.offsetS, g.tz.zone, g.nowMs)
  return g.tz.offsetS === null
    ? 'the gate printed no time zone of the Mac (gate.sh too old: regenerate the stage and run the gate again): its process starts are the Mac\'s local wall time, the agent\'s are UTC, so every long-running process would look gone and back'
    : 'the gate printed the Mac\'s offset but no zone (/etc/localtime names none it can read): an offset is the gate\'s own moment\'s, an hour off for a process started in the other season; regenerate the stage and run the gate again'
}

const hhmm = (s: number): string => `${s < 0 ? '-' : '+'}${String(Math.floor(Math.abs(s) / 3600)).padStart(2, '0')}${String(Math.floor(Math.abs(s) % 3600 / 60)).padStart(2, '0')}`

/**
 * ps's lstart and `date +%z` follow the gate shell's TZ, the zone is the one /etc/localtime names: the two agree only when the
 * shell's offset is the zone's offset at the gate's own moment. A shell with TZ set elsewhere would print wall times the zone's
 * rules then shift by the difference, so such a gate is refused, as is one whose offset or clock cannot be read to check it.
 */
function zoneMismatch(offsetS: number | null, zone: string, nowMs: number): string | null {
  if (offsetS === null || !Number.isFinite(nowMs)) return `the gate's clock could not be checked against the zone ${zone} (no readable \`date +%z\` line or gate clock): ps's start times follow the gate shell's TZ, which may not be that zone; run the gate again`
  const want = zoneOffsetAt(Math.floor(nowMs / 1000), zone)
  return offsetS === want ? null : `the gate shell's offset ${hhmm(offsetS)} is not the zone ${zone}'s ${hhmm(want)} at the gate's moment: ps printed start times in the shell's TZ, not that zone; run the gate again from a shell with no TZ set`
}

/**
 * A start second as text: true UTC with a Z, or (`local`: a start that is the Mac's wall time read as UTC, GateFacts.startsUtc false)
 * that wall time said to be the Mac's local time.
 */
export function startWhen(t: string, local: boolean): string {
  if (!/^\d+$/.test(t)) return t
  const iso = new Date(Number(t) * 1000).toISOString().replace(/\.000Z$/, 'Z')
  return local ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} (the Mac's local time)` : iso
}
