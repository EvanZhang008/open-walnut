/**
 * The person's browser borrowed through the old leader's machine after the switch (the design's
 * "a browser task forwarded through the replica"; console-rehearsal.ts runs it): the Walnut
 * extension in that machine's Chrome was paired while A led and keeps its server address,
 * http://localhost:<A's port>, which after the switch is A's console replica of B. Here a stand-in
 * extension polls exactly as the real one does (packages/browser-extension/src/agent.ts: POST
 * /api/v1/browser/poll with its device token, waitMs 25 s, results to /browser/result), and:
 *
 *   before the switch   it pairs with A and A drives it (the baseline);
 *   B leads             B sees it through A's console, a browser call made on B reaches it and
 *                       comes back, and so does one made at A's console (a session on A);
 *   B cut off           a call at A's console answers at once that the leader is away, never hangs;
 *   B back              B drives it again, without a new pairing;
 *   all along           it never hears that its token is gone (401 not_paired or token_refused:
 *                       the real extension then forgets its pairing and the person pairs again).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Checks } from './rehearsal.js'
import type { ConsoleWorld } from './console-world.js'

const FORGETS = new Set(['not_paired', 'token_refused', 'not_extension'])

interface Seen { id: string; action: string; args: Record<string, unknown> }

export interface BorrowedBrowser {
  beforeSwitch(cw: ConsoleWorld, c: Checks): Promise<void>
  online(cw: ConsoleWorld, c: Checks): Promise<void>
  away(cw: ConsoleWorld, c: Checks): Promise<void>
  back(cw: ConsoleWorld, c: Checks): Promise<void>
  /** Ends the stand-in and adds the all-along check. */
  end(c: Checks): Promise<void>
}

async function json(res: Response): Promise<Record<string, any>> {
  return await res.json().catch(() => ({})) as Record<string, any>
}

const codeOf = (body: Record<string, any>): string | undefined =>
  typeof body.code === 'string' ? body.code : typeof body.error?.code === 'string' ? body.error.code : undefined

export function borrowedBrowser(): BorrowedBrowser {
  let base = ''
  let token = ''
  let on = false
  let loop: Promise<void> | null = null
  const seen: Seen[] = []
  const answers = new Map<number, number>()
  const forgot: string[] = []
  let polls = 0
  let next = 700

  const poll = async () => {
    while (on) {
      let res: Response
      try {
        res = await fetch(`${base}/api/v1/browser/poll`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ browser: 'chrome', version: '9.9.9', caps: ['screenshot', 'input-v2'], tabs: [], waitMs: 25_000 }),
          signal: AbortSignal.timeout(40_000),
        })
      } catch {
        await new Promise((r) => setTimeout(r, 1000))
        continue
      }
      polls++
      answers.set(res.status, (answers.get(res.status) ?? 0) + 1)
      const body = await json(res)
      const code = codeOf(body)
      if (res.status === 401 && code && FORGETS.has(code)) forgot.push(`${new Date().toISOString()} ${code}`)
      if (res.status !== 200) { await new Promise((r) => setTimeout(r, 1000)); continue }
      for (const cmd of (body.commands ?? []) as Seen[]) {
        seen.push(cmd)
        const result = cmd.action === 'open' ? { tab: next++, url: cmd.args.url, title: 'Borrowed', window: 'agent', windowState: 'normal' }
          : cmd.action === 'tabs' ? { tabs: [] } : { tab: cmd.args.tab ?? 0 }
        await fetch(`${base}/api/v1/browser/result`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ id: cmd.id, ok: true, result }), signal: AbortSignal.timeout(20_000),
        }).catch(() => undefined)
      }
    }
  }

  /**
   * A browser call as a caller on that machine makes it, timed: the person's loopback console, or,
   * with `sid`, an agent session of a task there (the header the browser op sends) listing its tabs.
   */
  const act = async (port: number, url: string, timeoutMs = 60_000, sid?: string) => {
    const t0 = Date.now()
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/browser/act`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
        body: JSON.stringify(sid ? { action: 'tabs' } : { action: 'open', url }), signal: AbortSignal.timeout(timeoutMs),
      })
      return { status: res.status, body: await json(res), ms: Date.now() - t0 }
    } catch (err) {
      return { status: 0, body: { error: String(err) }, ms: Date.now() - t0 }
    }
  }

  /** A session of a task in a home (the seed's), by its records. */
  const sessionIn = (home: string): { sid: string; taskId: string } | null => {
    try {
      const store = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')) as { sessions?: Array<{ claudeSessionId?: string; taskId?: string }> }
      const r = store.sessions?.find((x) => x.claudeSessionId && x.taskId)
      return r ? { sid: r.claudeSessionId!, taskId: r.taskId! } : null
    } catch { return null }
  }

  const listed = async (port: number) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/browser/status`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
    const body = res ? await json(res) : {}
    return Array.isArray(body.browsers) && body.browsers.length > 0
  }

  const until = async (fn: () => Promise<boolean>, ms: number) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await fn().catch(() => false)) return true
      await new Promise((r) => setTimeout(r, 1000))
    }
    return false
  }

  const opened = (url: string) => seen.some((s) => s.action === 'open' && s.args.url === url)
  const describe = (r: { status: number; body: Record<string, any>; ms: number }) => `${r.status} in ${r.ms} ms ${JSON.stringify(r.body).slice(0, 240)}`

  return {
    async beforeSwitch(cw, c) {
      base = `http://127.0.0.1:${cw.a.port}`
      const code = await json(await fetch(`${base}/api/devices/browser-code`, { method: 'POST' }))
      const paired = await json(await fetch(`${base}/api/v1/browser-pair`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.code, client: 'extension' }),
      }))
      token = typeof paired.token === 'string' ? paired.token : ''
      if (!c.add('borrow: the extension pairs with A while A leads', !!token, JSON.stringify({ code: !!code.code, paired: Object.keys(paired) }))) return
      on = true
      loop = poll()
      const seenByA = await until(() => listed(cw.a.port), 30_000)
      const url = 'https://borrow.example.test/before'
      const r = await act(cw.a.port, url)
      c.add('borrow: before the switch, a browser call on A reaches the extension', seenByA && r.status === 200 && opened(url), describe(r))
    },

    async online(cw, c) {
      if (!token) { c.add('borrow: B leads', false, 'no pairing'); return }
      const listedOnB = await until(() => listed(cw.b.port), 120_000)
      c.add('borrow: the extension, still at A\'s address, is listed on B (its polls go through A\'s console)', listedOnB)
      const onB = 'https://borrow.example.test/from-the-leader'
      const r1 = await act(cw.b.port, onB)
      c.add('borrow: a browser call made on B (the leader) reaches the extension through A\'s console and comes back', r1.status === 200 && r1.body.ok !== false && opened(onB), describe(r1))
      const onA = 'https://borrow.example.test/from-the-old-machine'
      const r2 = await act(cw.a.port, onA)
      c.add('borrow: a browser call made at A\'s console (a session on the old machine) goes to B and back', r2.status === 200 && r2.body.ok !== false && opened(onA), describe(r2))
      // The browser op of an agent session on the leader, by its own header: placed as its task's
      // call there, and its command reaches the extension through A's console with that owner.
      const s = sessionIn(cw.b.home)
      const name = 'borrow: an agent session\'s browser call on B, as its task, reaches the extension through A\'s console'
      if (!s) { c.add(name, false, 'no session record on B'); return }
      const before = seen.length
      const r3 = await act(cw.b.port, '', 60_000, s.sid)
      const reached = seen.slice(before).some((x) => x.action === 'tabs' && (x.args as { owner?: unknown }).owner === `task:${s.taskId}`)
      c.add(name, r3.status === 200 && reached, `${describe(r3)}; the extension saw ${JSON.stringify(seen.slice(before).map((x) => [x.action, (x.args as { owner?: unknown }).owner]))}`)
    },

    async away(cw, c) {
      if (!token) return
      const r = await act(cw.a.port, 'https://borrow.example.test/while-away', 90_000)
      // The leader is away: the console says so (needs_leader, a gateway timeout), at once; never a hang, never a 200 it did not do.
      c.add('borrow: B cut off, a browser call at A\'s console answers that the leader is away, in under 30 s', r.status >= 500 && r.status < 600 && r.ms < 30_000, describe(r))
    },

    async back(cw, c) {
      if (!token) return
      const url = 'https://borrow.example.test/after-back'
      let r = await act(cw.b.port, url)
      const end = Date.now() + 120_000
      while (!(r.status === 200 && opened(url)) && Date.now() < end) {
        await new Promise((res) => setTimeout(res, 3000))
        r = await act(cw.b.port, url)
      }
      c.add('borrow: B back, it drives the extension again with no new pairing', r.status === 200 && opened(url), describe(r))
    },

    async end(c) {
      on = false
      await Promise.race([loop, new Promise((r) => setTimeout(r, 45_000))])
      if (!token) return
      c.add('borrow: all along, the extension never heard its pairing was gone (no 401 not_paired / token_refused)', forgot.length === 0,
        `${polls} polls, answers ${JSON.stringify(Object.fromEntries(answers))}${forgot.length ? `; forgot at ${forgot.slice(0, 3).join(', ')}` : ''}`)
    },
  }
}
