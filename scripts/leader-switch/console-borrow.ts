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
 *                       comes back, and so does one made at A's console; an agent session that
 *                       runs on A (seeded into A's home before it boots) reaches it from A's
 *                       console, and its id named on B gets none of its task's tabs;
 *   B cut off           a call at A's console answers at once that the leader is away, never hangs;
 *   B back              B drives it again, without a new pairing;
 *   all along           it never hears that its token is gone (401 not_paired or token_refused:
 *                       the real extension then forgets its pairing and the person pairs again).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Checks } from './rehearsal.js'
import { HOST_KEY_A, type ConsoleWorld } from './console-world.js'
import { REPO } from './world.js'

/** The task and its session the seed writes into A's home. */
export const BORROW_TASK = 'task-marina-borrow'
export const BORROW_SESSION = '00000000-0000-4000-8000-0000000b0770'

/**
 * One task and one session of it, written the way Walnut writes them (task-db, session-db). The
 * session's row names A's host key, as a real switch's session-hosts step leaves a session of the
 * old leader's own daemon (core/leader/switch/session-hosts.ts: it stays on the machine that ran
 * it). This rehearsal runs on one machine with no reverse standby, so that step does not run here.
 */
const SEED = (src: string, root: string) => `
process.umask(0o077)
const c = await import(${JSON.stringify(path.join(src, 'constants.ts'))})
if (!c.WALNUT_HOME.startsWith(${JSON.stringify(root + path.sep)})) { process.stderr.write('REFUSING: not a rehearsal home ' + c.WALNUT_HOME + '\\n'); process.exit(3) }
const taskDb = await import(${JSON.stringify(path.join(src, 'core/task-db.ts'))})
const sessionDb = await import(${JSON.stringify(path.join(src, 'core/session-db.ts'))})
const put = (db, table, row) => { const cols = Object.keys(row).filter((k) => row[k] !== undefined); db.prepare('INSERT INTO ' + table + ' (' + cols.join(',') + ') VALUES (' + cols.map((x) => '@' + x).join(',') + ')').run(Object.fromEntries(cols.map((x) => [x, row[x]]))) }
const at = new Date(Date.UTC(2026, 9, 10, 8, 0, 0)).toISOString()
put(taskDb.getDb(), 'tasks', taskDb.taskToRow({ id: ${JSON.stringify(BORROW_TASK)}, title: 'Marina borrow task', status: 'todo', phase: 'IN_PROGRESS', priority: 'none', project: 'marina', source: 'local', created_at: at, updated_at: at, description: 'Looks something up in the borrowed browser.', tags: [] }))
put(sessionDb.getDb(), 'sessions', sessionDb.sessionToRow({ claudeSessionId: ${JSON.stringify(BORROW_SESSION)}, taskId: ${JSON.stringify(BORROW_TASK)}, project: 'marina', process_status: 'idle', mode: 'default', startedAt: at, lastActiveAt: at, messageCount: 3, cwd: '/home/marina/work', title: 'Marina borrow session', host: ${JSON.stringify(HOST_KEY_A)} }))
taskDb.closeDb(); sessionDb.closeDb()
process.stdout.write('SEEDED\\n')
`

const FORGETS = new Set(['not_paired', 'token_refused', 'not_extension'])

interface Seen { id: string; action: string; args: Record<string, unknown> }

export interface BorrowedBrowser {
  /** console-rehearsal.ts `seedHome`: one task and one session of it in A's home, before A boots. */
  seedHome(home: string, env: Record<string, string>): Promise<void>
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

/** `root`: the rehearsal's own directory, which A's home is under (the seed refuses any other home). */
export function borrowedBrowser(root: string): BorrowedBrowser {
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
   * with `sid`, an agent session there (the header the browser op sends) listing its own tabs.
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

  /** An agent session's call, made on `port`: answered, and whose tabs the extension was asked for. */
  const asSession = async (port: number) => {
    const before = seen.length
    const r = await act(port, '', 60_000, BORROW_SESSION)
    const got = seen.slice(before).filter((x) => x.action === 'tabs').map((x) => (x.args as { owner?: unknown }).owner)
    return { answered: r.status === 200 && got.length > 0, owners: got, detail: `${describe(r)}; the extension saw tabs for ${JSON.stringify(got)}` }
  }

  return {
    async seedHome(home, env) {
      const file = path.join(root, 'borrow-seed.mts')
      fs.writeFileSync(file, SEED(path.join(REPO, 'src'), path.resolve(root)))
      fs.mkdirSync(home, { recursive: true })
      const out = execFileSync(process.execPath, [file], { env: { ...process.env, ...env, OPEN_WALNUT_HOME: home }, encoding: 'utf8', timeout: 120_000 })
      if (!out.includes('SEEDED')) throw new Error(`the borrow seed did not finish: ${out.slice(-500)}`)
    },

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
      // The seeded session runs on A (its row names A's host key). Its own call comes in at A's
      // console, as the `walnut` of a session the old leader started still calls the port it was
      // given (OPEN_WALNUT_API_URL). The console is a device to B (replica/console-door.ts), so B
      // cannot tell that call is the session's: it reaches the extension, under the tabs of agents B
      // cannot place, not the task's own (docs/reference/leader-switch-console.md, Not built yet).
      // Sessions B starts on A call through A's daemon gateway, which carries their identity.
      const onOld = await asSession(cw.a.port)
      c.add('borrow: an agent session on A, calling at A\'s console, reaches the extension (under the shared agent tabs: the console is a device to B)',
        onOld.answered && onOld.owners.every((o) => o === 'agent'), onOld.detail)
      // A name is no proof: the same session named by a caller on B, where it does not run, gets none of its task's tabs.
      const onLeader = await asSession(cw.b.port)
      c.add('borrow: the session\'s id named on B, where it does not run, gets none of its task\'s tabs', onLeader.answered && !onLeader.owners.includes(`task:${BORROW_TASK}`), onLeader.detail)
    },

    async away(cw, c) {
      if (!token) return
      const r = await act(cw.a.port, 'https://borrow.example.test/while-away', 90_000)
      // The leader is away: the console says so (needs_leader, a gateway timeout), at once; never a hang, never a 200 it did not do.
      c.add('borrow: B cut off, a browser call at A\'s console answers that the leader is away, in under 30 s', r.status >= 500 && r.status < 600 && r.ms < 30_000, describe(r))
      // B runs where this rehearsal runs: on anything but a Mac, the console's words name Walnut's leader, not "your Mac" (replication/leader-words.ts).
      if (process.platform !== 'darwin') {
        const words = JSON.stringify(r.body)
        c.add('borrow: B is no Mac, so the away answer says Walnut\'s leader, not your Mac', !/\b[Yy]our Mac\b/.test(words) && (r.body.error?.code !== 'needs_leader' || words.includes('Walnut\'s leader')), words.slice(0, 240))
      }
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
