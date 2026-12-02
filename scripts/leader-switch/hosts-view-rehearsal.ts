/**
 * Settings > Remote Hosts' part of the switchable leader, read and checked with real servers
 * (docs/reference/leader-switch-hosts.md): GET /api/leader-hosts on the leader names it the main Walnut, the other
 * machine the standby copy and a switch target, and the witnesses holding its record; a caller that is not on this
 * machine (a phone) reads the same and may not start a check; the readiness check started on the other machine's row
 * runs every part of the switch's preflight and changes nothing about who leads.
 *
 * `expect` is the verdict the world's shape gives: a dev box with its own witness can lead again after a switch
 * ('ready'); a Mac-shaped leader whose majority needs the companion's relay, with leader_switch.relay_commit off,
 * cannot ('one-way'); a candidate that reaches a majority only through that relay is refused ('refused').
 *
 * With LEADER_HOSTS_BROWSER=<dir> the same page is then walked in a browser (hosts-view-browser.ts): the desktop at the
 * Mac app's window size and a phone, recorded into <dir>/<label>/.
 */
import type { Checks } from './rehearsal.js'
import type { Machine } from './world.js'

export interface HostsViewKit {
  c: Checks
  api(m: Machine, method: string, urlPath: string, body?: unknown, opId?: string, headers?: Record<string, string>): Promise<{ status: number; json: any }>
  leader: Machine
  other: Machine
  /** The other machine's row on the leader: its `hosts` key there. */
  otherHost: string
  marker(home: string): Promise<unknown>
  switchState(home: string): Promise<{ id?: string } | null>
  waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs?: number, everyMs?: number): Promise<T>
  log(s: string): void
  /** Writes, then the standby caught up: a check right after a switch back reads the copy before its next batch. */
  caughtUp?(label: string): Promise<void>
}

/** A caller off this machine, as a phone through the tunnel reaches the leader (request-origin.ts: the header only lowers trust). */
const ELSEWHERE = { 'x-walnut-origin': 'remote-http' }

export async function hostsView(k: HostsViewKit, label: string, expect: 'ready' | 'one-way' | 'refused', witnesses = 3): Promise<void> {
  const { c, leader: L, other: O } = k
  // The page reads the witnesses at most every 15 s, as the permission's runtime last reached them: a witness behind a
  // relay that just came up is counted from the next read on, so the count is waited for (up to 90 s), then checked.
  const first = await k.api(L, 'GET', '/api/leader-hosts')
  const r = first.json?.witnesses?.naming === witnesses ? first : await k.waitFor(`${L.id}'s page to count ${witnesses} witnesses`, async () => {
    const g = await k.api(L, 'GET', '/api/leader-hosts')
    return g.json?.witnesses?.naming === witnesses ? g : null
  }, 90_000, 5_000).catch(() => first)
  const f = r.json
  c.add(`${label}: ${L.id}'s page names it the main Walnut, ${O.id} the standby copy and a switch target, and ${witnesses} witnesses holding its record`,
    r.status === 200 && f?.on === true && f.canAct === true && f.here?.leads === true && f.here?.permit?.state === 'leading'
      && f.standby?.host === k.otherHost && f.hosts?.[k.otherHost]?.role === 'standby' && f.hosts?.[k.otherHost]?.switchTarget === true
      && !!f.standby?.held && f.witnesses?.naming === witnesses,
    JSON.stringify({ status: r.status, canAct: f?.canAct, here: f?.here, standby: f?.standby, host: f?.hosts?.[k.otherHost], witnesses: f?.witnesses }).slice(0, 900))
  const far = await k.api(L, 'GET', '/api/leader-hosts', undefined, undefined, ELSEWHERE)
  const refused = await k.api(L, 'POST', '/api/leader-hosts/check', { host: k.otherHost }, undefined, ELSEWHERE)
  c.add(`${label}: a caller off ${L.id} reads the same facts, read only, and its check is refused (403)`,
    far.json?.on === true && far.json?.canAct === false && far.json?.standby?.host === k.otherHost && refused.status === 403,
    `canAct ${far.json?.canAct}; check ${refused.status} ${JSON.stringify(refused.json).slice(0, 200)}`)
  const before = (await k.switchState(L.home))?.id ?? null
  // As every switch waits for its standby first: the copy row reads the last batch (a switch back just repaired the
  // copy's drift; the next batch says it is clean).
  if (expect === 'ready') await k.caughtUp?.(`${label} check`)
  const t0 = Date.now()
  const start = await k.api(L, 'POST', '/api/leader-hosts/check', { host: k.otherHost })
  const id = start.json?.check?.id as string | undefined
  const check = await k.waitFor(`the readiness check of ${O.id} to finish`, async () => {
    const g = await k.api(L, 'GET', '/api/leader-hosts/check')
    const ch = g.json?.check
    return ch?.id === id && ch?.finishedAt ? ch : null
  }, 300_000, 1_000).catch(() => null) as { verdict?: string; rows?: Array<{ key: string; state: string; why?: string }> } | null
  k.log(`${label}: readiness check of ${O.id} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${check?.verdict} ${JSON.stringify(check?.rows?.map((x) => [x.key, x.state]))}`)
  const rows = Object.fromEntries((check?.rows ?? []).map((x) => [x.key, x.state]))
  const want: Record<string, string> = expect === 'ready'
    ? { permit: 'ready', 'witnesses-here': 'ready', copy: 'ready', 'witnesses-there': 'ready', run: 'ready', 'caught-up': 'ready', sessions: 'ready', 'way-back': 'ready' }
    : expect === 'one-way'
      ? { permit: 'ready', 'witnesses-here': 'ready', copy: 'ready', 'witnesses-there': 'ready', run: 'ready', 'caught-up': 'ready', sessions: 'ready', 'way-back': 'not-yet' }
      : { permit: 'ready', 'witnesses-here': 'ready', copy: 'ready', 'witnesses-there': 'refused' }
  const rowsOk = Object.entries(want).every(([key, state]) => rows[key] === state)
  c.add(`${label}: the readiness check of ${O.id}, started on its row, says ${expect} with each part as the switch's preflight reads it`,
    start.status === 200 && !!id && check?.verdict === expect && rowsOk,
    JSON.stringify({ start: start.status, verdict: check?.verdict, rows: check?.rows }).slice(0, 1500))
  // The takeover's brake reads the same check (takeover-window.ts): it lets a window turn it on only with the way back.
  const facts = (await k.api(L, 'GET', '/api/leader-hosts')).json
  const refusal = facts?.section?.takeoverRefusal
  // A refused check says nothing of its own about the way back: only the ready and one-way worlds are asserted.
  if (expect !== 'refused') {
    c.add(`${label}: the page says a window may turn the automatic takeover on only with the way back (${expect === 'ready' ? 'not refused' : 'refused one-way'})`,
      expect === 'ready' ? refusal === null : refusal === 'one-way', JSON.stringify({ takeoverRefusal: refusal }))
  }
  const browserOut = process.env.LEADER_HOSTS_BROWSER
  if (browserOut) {
    const { hostsViewBrowser } = await import('./hosts-view-browser.js')
    const videos = await hostsViewBrowser({ c, url: `http://127.0.0.1:${L.port}/`, out: browserOut, label, otherHost: k.otherHost, expect, log: k.log })
    k.log(`${label}: browser recordings ${videos.join(' ')}`)
  }
  const after = await k.api(L, 'GET', '/api/leader-hosts')
  c.add(`${label}: the ${browserOut ? 'checks' : 'check'} changed nothing (${L.id} still leads, no marker, no switch begun on its home)`,
    after.json?.here?.permit?.state === 'leading' && !(await k.marker(L.home)) && ((await k.switchState(L.home))?.id ?? null) === before,
    JSON.stringify(after.json?.here))
}
