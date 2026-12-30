/**
 * net-sim's per-profile numbers: reads <dir>/<profile>.json (measure.ts) and its events
 * (netsim.sh), writes <dir>/summary.json and <dir>/summary.md.
 *
 *   bun summary.ts <results dir>
 *
 * Latency is p50 / p95 / max over the probes that answered; failures are counted apart.
 * Recovery (event profiles): from the moment the link came back (`mend`) to the end of the
 * first host_exec that started after it and answered in normal time, followed by two more
 * that did too ("normal": under 3x the clean p50, at least 1.5 s). `firstOk` is the first
 * answer at all after the mend, however slow.
 */
import fs from 'node:fs'
import path from 'node:path'

interface Probe { kind: string; t: number; ms: number; ok: boolean; status?: number; error?: string }
interface Result { profile: string; mode: string; t0: number; probes: Probe[]; logs: Record<string, number>; netLogs: Record<string, number>; wire?: { seconds: number; upKBps: number; downKBps: number } | null }

const dir = process.argv[2]
if (!dir) throw new Error('usage: summary.ts <results dir>')
const KINDS = ['icmp', 'relayHttp', 'linkFloor', 'hostExec', 'sessionStart', 'firstReply', 'historyRead']

function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}
/** A probe the event loop did not send (four of its kind still waiting): not a measurement. */
const skipped = (p: Probe) => !p.ok && (p.error ?? '').startsWith('skipped')
function stats(all: Probe[]) {
  const ps = all.filter((p) => !skipped(p))
  const ok = ps.filter((p) => p.ok).map((p) => p.ms).sort((a, b) => a - b)
  const errors: Record<string, number> = {}
  for (const p of ps) if (!p.ok) { const k = (p.error ?? `status ${p.status}`).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/\d+(\.\d+)?\s*(ms|s)\b/g, 'N$2').slice(0, 160); errors[k] = (errors[k] ?? 0) + 1 }
  return { n: ps.length, ok: ok.length, p50: pct(ok, 50), p95: pct(ok, 95), max: ok.length ? ok[ok.length - 1] : null, errors, notSent: all.length - ps.length }
}

const results: Result[] = fs.readdirSync(dir).filter((f) => /^[a-z-]+\.json$/.test(f) && f !== 'summary.json')
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Result)
const order = ['clean', 'public-wifi', 'lossy', 'thin-uplink', 'choked-uplink', 'blackout', 'network-change', 'sleep-wake', 'satellite', 'satellite-outage']
results.sort((a, b) => order.indexOf(a.profile) - order.indexOf(b.profile))
const cleanP50 = (() => {
  const c = results.find((r) => r.profile === 'clean')
  return c ? stats(c.probes.filter((p) => p.kind === 'hostExec')).p50 : null
})()
const normalMs = Math.max(1500, 3 * (cleanP50 ?? 500))

function recovery(r: Result) {
  const evFile = path.join(dir, `${r.profile}.events.jsonl`)
  if (!fs.existsSync(evFile)) return null
  const ev = fs.readFileSync(evFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; at: number })
  const cut = ev.find((e) => e.event === 'cut')?.at
  const mend = ev.find((e) => e.event === 'mend')?.at
  if (!cut || !mend) return null
  const execs = r.probes.filter((p) => p.kind === 'hostExec' && !skipped(p)).map((p) => ({ ...p, at: r.t0 + p.t })).sort((a, b) => a.at - b.at)
  const after = execs.filter((p) => p.at >= mend)
  const firstOk = after.find((p) => p.ok)
  let recovered: number | null = null
  for (let i = 0; i < after.length; i++) {
    const run = after.slice(i, i + 3)
    if (run.length === 3 && run.every((p) => p.ok && p.ms <= normalMs)) { recovered = after[i].at + after[i].ms - mend; break }
  }
  const during = execs.filter((p) => p.at >= cut && p.at < mend)
  const floor = r.probes.filter((p) => p.kind === 'linkFloor' && !skipped(p)).map((p) => ({ ...p, at: r.t0 + p.t })).filter((p) => p.at >= mend)
  const floorOk = floor.find((p) => p.ok)
  return {
    outageS: Math.round((mend - cut) / 1000),
    firstOkMs: firstOk ? firstOk.at + firstOk.ms - mend : null,
    recoveredMs: recovered,
    linkFloorFirstOkMs: floorOk ? floorOk.at + floorOk.ms - mend : null,
    failedAfterMend: after.filter((p) => !p.ok).length,
    slowAfterMend: after.filter((p) => p.ok && p.ms > normalMs).length,
    startedDuringOutage: during.length,
    answeredFromOutage: during.filter((p) => p.ok).length,
    /** How long a host_exec started during the outage took to fail (the link's loss noticed), p50. */
    outageFailMs: pct(during.filter((p) => !p.ok).map((p) => p.ms).sort((a, b) => a - b), 50),
  }
}

const out = results.map((r) => ({
  profile: r.profile,
  kinds: Object.fromEntries(KINDS.map((k) => [k, stats(r.probes.filter((p) => p.kind === k))]).filter(([, s]) => (s as { n: number }).n > 0)),
  recovery: recovery(r),
  wire: r.wire ?? null,
  logs: r.logs,
  netLogs: r.netLogs,
}))
fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ normalMs, profiles: out }, null, 1))

const f = (v: number | null | undefined) => (v === null || v === undefined ? '-' : v >= 10_000 ? `${(v / 1000).toFixed(1)}s` : `${v}ms`)
const lines: string[] = ['# net-sim results', '', `"Normal" host_exec: under ${normalMs} ms (3x clean p50, at least 1.5 s).`, '']
lines.push('| profile | probe | ok/n | p50 | p95 | max |', '|---|---|---|---|---|---|')
for (const r of out) {
  for (const [k, s] of Object.entries(r.kinds)) {
    const st = s as ReturnType<typeof stats>
    lines.push(`| ${r.profile} | ${k} | ${st.ok}/${st.n} | ${f(st.p50)} | ${f(st.p95)} | ${f(st.max)} |`)
  }
}
if (out.some((r) => r.recovery)) lines.push('', '## Recovery after the event', '', '"first answer" and "back to normal" count from the moment the link came back.', '', '| profile | outage | host_exec in the outage fails after | first answer | back to normal | link floor back | failed after | slow after |', '|---|---|---|---|---|---|---|---|')
for (const r of out) if (r.recovery) {
  const v = r.recovery
  lines.push(`| ${r.profile} | ${v.outageS}s | ${f(v.outageFailMs)} | ${f(v.firstOkMs)} | ${f(v.recoveredMs)} | ${f(v.linkFloorFirstOkMs)} | ${v.failedAfterMend} | ${v.slowAfterMend} |`)
}
lines.push('', '## What the leader sent and received on the link', '', '| profile | seconds | up KB/s | down KB/s |', '|---|---|---|---|')
for (const r of out) if (r.wire) lines.push(`| ${r.profile} | ${r.wire.seconds} | ${r.wire.upKBps} | ${r.wire.downKBps} |`)
lines.push('', '## Leader log lines per run', '')
const logKeys = [...new Set(out.flatMap((r) => [...Object.keys(r.logs ?? {}), ...Object.keys(r.netLogs ?? {})]))]
lines.push(`| profile | ${logKeys.join(' | ')} |`, `|---|${logKeys.map(() => '---').join('|')}|`)
for (const r of out) lines.push(`| ${r.profile} | ${logKeys.map((k) => (r.logs?.[k] ?? r.netLogs?.[k] ?? 0)).join(' | ')} |`)
lines.push('', '## Failures', '')
for (const r of out) for (const [k, s] of Object.entries(r.kinds)) {
  const errs = Object.entries((s as ReturnType<typeof stats>).errors)
  if (errs.length) lines.push(`- ${r.profile} ${k}: ${errs.map(([e, n]) => `${n}x ${e}`).join('; ')}`)
}
fs.writeFileSync(path.join(dir, 'summary.md'), lines.join('\n') + '\n')
console.log(lines.join('\n'))
