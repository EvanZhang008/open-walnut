/**
 * An approval a session asks for while the Mac is away reaches the phone through the cloud
 * companion, and the command goes on: every piece a real process (docs/reference/approvals.md,
 * "While the Mac is away: asks the cloud companion keeps").
 *
 *   the Mac        a real Walnut server and its own process manager (stopped with SIGSTOP: a lid close)
 *   the companion  a real cloud-mode server; it takes the lead of the dev box while the Mac is quiet
 *   the dev box    a real process manager; its session S runs the real `walnut approve`, started by
 *                  S's own CLI as its Bash tool would (tests/helpers/live-step-session.ts), so the
 *                  call takes the session's own way: the gateway `walnut` on its PATH, the dev
 *                  box's process manager, then whoever leads the dev box
 *   the phone      a paired device's token on the companion's /api/v1
 * The world is tests/helpers/live-twin-mac.ts. Only the Claude CLI is a mock.
 *
 * How the feature is turned on here, which is how it is turned on for real:
 *   the Mac        config.yaml `experimental: { companion_owns_asks: true }` (Settings, Experimental),
 *                  and `approvals: { ask_me: true }` so its own asks wait for a person
 *   the companion  its OWN config.yaml `experimental: { companion_owns_asks: true }` (its settings
 *                  are its own file, no copy of the Mac's), and the capability in its unit's
 *                  environment: WALNUT_CAPABILITIES=<the companion's defaults>,lead-approvals
 *   the dev box    nothing: its process manager names `caller-proof-v1` and `ask-again-v1` itself
 * The companion takes an ask only once the Mac named the journal kind `approval-state` in a drain
 * (the roll-out brake): the first test waits for that, as a real roll-out has to.
 *
 * Each case reads what the person and the session get: the list a phone reads on the companion
 * and the one the Mac serves, the command's exit code and last words, whether the step behind
 * `&&` ran and how often, the spends in the store that owns the ask, and what S's CLI was told.
 * With LED_ASKS_EVIDENCE_DIR set, every process's log and both stores are copied there before
 * the cleanup.
 *
 * The second world is the stopgap beside it: the same cluster with the experiment off.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { inboxOf } from '../helpers/live-daemon.js'
import { guardLogOf } from '../helpers/live-run.js'
import { liveStepFiles, runLiveStep, type LiveStep, type LiveStepExit } from '../helpers/live-step-session.js'
import { MANIFESTS } from '../../src/core/capabilities.js'
import { ownerOfApprovalId } from '../../src/core/approvals/approval-owner.js'
import { LED_ASKS_EXPERIMENT, LED_ASK_JOURNAL_KIND } from '../../src/core/approvals/led-asks.js'
import { APPROVE_EXIT, HELD_MARK } from '../../src/core/approvals/cli-core.js'
import { WAIT_HANDED_LINE } from '../../src/providers/wait-hand-core.js'
import {
  KEEPER, S, api, companionHearsMac, companionLeads, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone,
  setupTwinMac, teardownTwinMac, waitFor, world, type Reply,
} from '../helpers/live-twin-mac.js'

/** What a companion that sets nothing has, and the one capability this feature adds. */
const CAPABILITIES = [...MANIFESTS.filter((m) => m.companionDefault).map((m) => m.name), 'lead-approvals'].join(',')
const EXPERIMENT_ON = ['experimental:', `  ${LED_ASKS_EXPERIMENT}: true`]
/** The Mac's own asks wait for a person (off, `walnut approve` goes ahead unasked: ask-me.ts). */
const ASK_ME = ['approvals:', '  ask_me: true']
const WHY = 'The release branch is ready and the checks passed.'
const DEVICE = { name: 'Test iPhone', kind: 'iphone' }

type Ask = Record<string, any>

/** The asks of one step, by its request line, in a list answer. */
const asksOf = (r: Reply, what: string): Ask[] => ((r.json.approvals ?? []) as Ask[]).filter((a) => a.what === what)
/** The list the phone reads (the companion's /api/v1). */
const phoneList = (all = false): Promise<Reply> => phone(`/api/v1/approvals${all ? '?status=all' : ''}`)
/** The list the Mac serves (what its console reads). */
const macList = (all = false): Promise<Reply> => api(world.primary, `/api/v1/approvals${all ? '?status=all' : ''}`)

const fileJson = (file: string): any => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
/** The companion's own store of the asks it keeps (led-asks.ts ledAsksFile), read as a file. */
const companionStore = (): Ask[] => (fileJson(path.join(world.companion.data, 'local', 'led-asks.json'))?.approvals ?? []) as Ask[]
/** The Mac's own store (approvals/store.ts), read as a file. */
const macStore = (): Ask[] => (fileJson(path.join(world.primary.data, 'approvals', 'approvals.json'))?.approvals ?? []) as Ask[]
/** The spends of a step in a store: its asks whose yes a command used (a no that was read lets nothing through). */
const spends = (store: Ask[], what: string): Ask[] => store.filter((a) => a.what === what && a.status === 'approved' && typeof a.consumedAt === 'string')
/** The Mac's notes of steps a host kept while it was away (approvals/held-asks.ts), read as a file. */
const macHeld = (what: string): Ask[] => ((fileJson(path.join(world.primary.data, 'approvals', 'held.json'))?.held ?? []) as Ask[]).filter((h) => h.what === what)

/** Where the step behind `&&` leaves a line each time it runs. */
const ranFile = (name: string): string => path.join(world.devbox.dir, `${name}.ran`)
const ranTimes = (name: string): number => { try { return fs.readFileSync(ranFile(name), 'utf8').split('\n').filter(Boolean).length } catch { return 0 } }

/** S runs `walnut approve "<what>" && <the step>`, as a script or an agent's plan does. */
function approveThenStep(name: string, what: string): LiveStep {
  return runLiveStep(world.devbox, S, name, ['/bin/sh', '-c', 'walnut approve "$1" --why "$2" --timeout 20m && echo ran >> "$3"', 'sh', what, WHY, ranFile(name)])
}

/** The step's end, with its output in the failure. */
async function ended(step: LiveStep, ms = 180_000): Promise<LiveStepExit> {
  return waitFor(() => step.exit(), ms, `the command of step ${step.name} to end`).catch((err: Error) => {
    err.message = `${err.message.split('\n')[0]}\n--- the command said ---\n${step.output().slice(-2000)}\n--- then ---\n${err.message.split('\n').slice(1).join('\n')}`
    throw err
  })
}
const lastWords = (step: LiveStep): string => step.output().trim().split('\n').at(-1) ?? ''

/** The phone's tap on an ask it read. */
async function tap(ask: Ask, decision: 'approve' | 'deny'): Promise<Reply> {
  return phone(`/api/v1/approvals/${ask.id}/answer`, { method: 'POST', body: JSON.stringify({ decision, digest: ask.digest, device: DEVICE }) })
}

/** The one open ask of a step on the phone's list while the Mac is away. */
async function askOnThePhone(what: string, notId?: string): Promise<Ask> {
  return waitFor(async () => {
    const r = await phoneList()
    const mine = r.status === 200 ? asksOf(r, what).filter((a) => a.id !== notId) : []
    return mine.length ? mine[0] : null
  }, 300_000, `the ask "${what}" on the phone's list`)
}

/**
 * The Mac is away and the companion leads the dev box. The companion's own view of the Mac
 * (server-role.ts leaderAnswers, which its list's `macAway` follows) is looked at every 5 s: it has
 * to say "answers" before the stop, or "does not answer" after it could still be the view of a
 * companion that has not looked since it started.
 */
async function macAway(): Promise<void> {
  await waitFor(() => companionHearsMac(), 120_000, 'the companion\'s own view to say the Mac answers, before it goes')
  await macGoes('asleep')
  await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
  await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), 120_000, 'the companion to lead the dev box')
}

async function macBack(): Promise<void> {
  await macReturns('asleep')
  await macHoldsDevboxAgain()
}

/** The dev box's process manager's log, in the order it wrote it (in batches: wait for a record, never read its absence at once). */
function devboxLog(): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = []
  for (const f of fs.readdirSync(world.devbox.dir).filter((x) => /^daemon-.*\.log$/.test(x)).sort()) {
    for (const l of fs.readFileSync(path.join(world.devbox.dir, f), 'utf8').split('\n')) {
      try { const r = JSON.parse(l) as Record<string, any>; if (r && typeof r.msg === 'string') out.push(r) } catch { /* not a record */ }
    }
  }
  return out
}

/** The lines S's CLI was told that speak of an approval (never the test's own marker). */
const toldOfApprovals = (): string[] => inboxOf(world.devbox, S).filter((m) => /approv|held|take the (same )?step/i.test(m))

/** What a run measured (how long the person and the command waited at each turn), printed once per world. */
const measured: Record<string, number> = {}
const since = (t0: number): number => Date.now() - t0

let marks = 0
/**
 * A message the phone sends S now, waited for at S's CLI: a session's messages arrive in order, so
 * whatever Walnut had to tell S before this point is in its inbox by the time the marker is.
 */
async function markerReachesS(): Promise<void> {
  const text = `Marker ${++marks}: carry on with the release notes.`
  await waitFor(async () => {
    const sent = await phone(`/api/v1/sessions/${S}/messages`, { method: 'POST', body: JSON.stringify({ text, messageId: `qm-led-marker-${marks}` }) })
    return sent.status === 202
  }, 120_000, 'the phone\'s marker to be taken')
  await waitFor(() => inboxOf(world.devbox, S).some((m) => m.includes(text)), 180_000, 'the marker at S\'s CLI')
}

/** Copies what a run leaves (LED_ASKS_EVIDENCE_DIR): the processes' logs, both stores, the steps, S's inbox. */
function keepEvidence(name: string): void {
  const took = { ...measured }
  // The next world measures its own.
  for (const k of Object.keys(measured)) delete measured[k]
  process.stdout.write(`LED-ASKS-EVIDENCE ${JSON.stringify({ world: name, measured: took })}\n`)
  const root = process.env.LED_ASKS_EVIDENCE_DIR
  if (!root || !world.base) return
  const keep = path.join(root, name)
  fs.mkdirSync(keep, { recursive: true })
  const copy = (from: string, as: string) => { try { fs.copyFileSync(from, path.join(keep, as)) } catch { /* not there */ } }
  for (const s of [world.primary, world.companion]) if (s.log) fs.writeFileSync(path.join(keep, `${s.name}-stderr.log`), s.log)
  for (const d of world.daemons) for (const f of fs.readdirSync(d.dir).filter((x) => /\.log$/.test(x))) copy(path.join(d.dir, f), `${d.name}-${f}`)
  for (const f of liveStepFiles(world.devbox, S)) copy(f, `step-${path.basename(f)}`)
  copy(path.join(world.companion.data, 'local', 'led-asks.json'), 'companion-store.json')
  copy(path.join(world.companion.data, 'cache', 'journal', 'drains.json'), 'companion-mac-drains.json')
  copy(path.join(world.primary.data, 'approvals', 'approvals.json'), 'mac-store.json')
  copy(path.join(world.primary.data, 'approvals', 'led-mirrors.json'), 'mac-mirrors.json')
  copy(path.join(world.primary.data, 'approvals', 'held.json'), 'mac-held.json')
  fs.writeFileSync(path.join(keep, 'measured.json'), JSON.stringify(took, null, 1))
  copy(guardLogOf(world.base), 'guard-hits.log')
  fs.writeFileSync(path.join(keep, 's-inbox.json'), JSON.stringify(inboxOf(world.devbox, S), null, 1))
}

describe.skipIf(!liveWallsAvailable())('approvals asked while the Mac is away reach the phone through the companion (real servers, real process manager)', () => {
  beforeAll(() => setupTwinMac('wla-', '', {
    stepCli: true,
    macConfig: [...EXPERIMENT_ON, ...ASK_ME],
    companionConfig: EXPERIMENT_ON,
    companionEnv: { WALNUT_CAPABILITIES: CAPABILITIES },
  }), 400_000)
  afterAll(async () => { keepEvidence('experiment-on'); await teardownTwinMac() }, 600_000)

  it('the Mac is up, and the companion heard that the Mac takes its asks back', async () => {
    await macIsUp()
    // The roll-out brake: the Mac names the kind only in a drain after the companion said it writes it.
    await waitFor(() => (fileJson(path.join(world.companion.data, 'cache', 'journal', 'drains.json'))?.kinds ?? []).includes(LED_ASK_JOURNAL_KIND),
      240_000, `the Mac to name ${LED_ASK_JOURNAL_KIND} in a drain of the companion's journal`)
  }, 400_000)

  describe('asked while the Mac is away', () => {
    const NAME = 'away-yes'
    const WHAT = 'Push release 2.4 to origin'
    let step: LiveStep
    let ask: Ask

    it('the companion keeps the ask, the phone lists it there and approves it, and the command goes on with one spend', async () => {
      await macAway()
      const asked = Date.now()
      step = approveThenStep(NAME, WHAT)
      ask = await askOnThePhone(WHAT)
      measured.awayAskToPhoneMs = since(asked)
      const list = await phoneList()
      expect(list.json.macAway).toBe(true)
      expect(asksOf(list, WHAT)).toHaveLength(1)
      expect(ownerOfApprovalId(ask.id)).toBe('companion')
      expect(ask).toMatchObject({ status: 'pending', owner: 'companion', requester: { host: KEEPER, sessionId: S, taskId: world.primary.out.taskId }, context: { why: WHY } })
      // The command waits; the step behind it has not run.
      expect(step.exit()).toBeNull()
      expect(ranTimes(NAME)).toBe(0)

      const tapped = Date.now()
      const yes = await tap(ask, 'approve')
      expect(yes.status, yes.text.slice(0, 400)).toBe(200)
      expect(yes.json.approval).toMatchObject({ id: ask.id, status: 'approved' })
      expect(await ended(step)).toEqual({ code: APPROVE_EXIT.approved, signal: null })
      measured.awayTapToExitMs = since(tapped)
      expect(lastWords(step)).toMatch(/^Approved /)
      expect(ranTimes(NAME)).toBe(1)
      // One spend, in the store that owns the ask; the Mac's own store never held it.
      expect(spends(companionStore(), WHAT).map((a) => a.id)).toEqual([ask.id])
      expect(macStore().filter((a) => a.what === WHAT)).toEqual([])
      expect(asksOf(await phoneList(), WHAT)).toEqual([])
    }, 600_000)

    it('the Mac continues: it shows that one ask as the companion\'s, answered and used, asks nothing again and tells S nothing', async () => {
      const woke = Date.now()
      await macBack()
      const mirror = await waitFor(async () => {
        const mine = asksOf(await macList(true), WHAT)
        return mine.length === 1 && mine[0].status === 'approved' && typeof mine[0].consumedAt === 'string' ? mine[0] : null
      }, 240_000, 'the Mac to show the ask answered and used')
      measured.backToMirrorMs = since(woke)
      expect(mirror).toMatchObject({ id: ask.id, owner: 'companion', status: 'approved' })
      await markerReachesS()
      // The person sees one ask, on either box, and nothing waits for him.
      expect(asksOf(await macList(true), WHAT).map((a) => a.id)).toEqual([ask.id])
      expect(asksOf(await phoneList(true), WHAT).map((a) => a.id)).toEqual([ask.id])
      expect(asksOf(await macList(), WHAT)).toEqual([])
      expect(macStore().filter((a) => a.what === WHAT)).toEqual([])
      expect(macHeld(WHAT)).toEqual([])
      expect(spends(companionStore(), WHAT)).toHaveLength(1)
      expect(ranTimes(NAME)).toBe(1)
      expect(toldOfApprovals()).toEqual([])
    }, 600_000)
  })

  describe('asked on the Mac, and the Mac goes away mid-wait', () => {
    const NAME = 'mid-wait'
    const WHAT = 'Publish the marina site to production'
    let step: LiveStep
    let first: Ask
    let second: Ask

    it('the same command run asks again on the companion, the phone approves the new ask, and the command goes on', async () => {
      step = approveThenStep(NAME, WHAT)
      first = await waitFor(async () => asksOf(await macList(), WHAT)[0] ?? null, 180_000, 'the ask on the Mac')
      expect(ownerOfApprovalId(first.id)).toBe('mac')
      expect(first).toMatchObject({ status: 'pending', requester: { host: KEEPER, sessionId: S } })
      expect(step.exit()).toBeNull()

      const stopped = Date.now()
      await macAway()
      const led = Date.now()
      // The wait that was on its way to the Mac goes to the companion the moment it leads (wait-hand-core.ts), and the step is asked again.
      // (Until then the phone lists the Mac's own ask, from the companion's copy of it.)
      second = await askOnThePhone(WHAT, first.id)
      measured.midWaitStopToPhoneMs = since(stopped)
      measured.midWaitLeadToPhoneMs = since(led)
      expect(step.output()).toContain(`asked again on the cloud companion (id ${second.id}, in place of ${first.id})`)
      // The order, by the dev box's process manager's own log: the wait in flight was handed to the companion, the
      // step was asked again after that, and by then the Mac's relay of the wait had not run out its time (its end,
      // "primary timed out", is what the command used to wait for: the call's whole 90 s).
      const isHand = (r: Record<string, any>) => r.msg === WAIT_HANDED_LINE && r.op === 'approval_wait' && r.callerSid === S
      const untilAskedAgain = await waitFor(() => {
        const log = devboxLog()
        const hand = log.findIndex(isHand)
        const again = log.findIndex((r, i) => hand >= 0 && i > hand && r.msg === 'gateway: answered offline' && r.op === 'approval_request')
        return again > hand ? log.slice(0, again + 1) : null
      }, 120_000, 'the hand of the wait, then the ask made again, in the dev box\'s log')
      expect(untilAskedAgain.filter(isHand)).toHaveLength(1)
      expect(untilAskedAgain.filter((r) => r.msg === 'gateway: primary timed out' && r.op === 'approval_wait')).toEqual([])
      // And the command never said it lost Walnut: it went from its wait straight to the new ask.
      expect(step.output()).not.toContain('lost Walnut')
      expect(ownerOfApprovalId(second.id)).toBe('companion')
      expect(second).toMatchObject({ status: 'pending', owner: 'companion', supersedes: first.id, requester: { host: KEEPER, sessionId: S } })
      // The phone is asked the step once: the new ask stands in the list for the Mac's.
      expect(asksOf(await phoneList(), WHAT).map((a) => a.id)).toEqual([second.id])
      expect(step.exit()).toBeNull()

      const yes = await tap(second, 'approve')
      expect(yes.status, yes.text.slice(0, 400)).toBe(200)
      expect(await ended(step)).toEqual({ code: APPROVE_EXIT.approved, signal: null })
      expect(lastWords(step)).toMatch(/^Approved /)
      expect(ranTimes(NAME)).toBe(1)
      expect(spends(companionStore(), WHAT).map((a) => a.id)).toEqual([second.id])
    }, 600_000)

    it('the Mac continues: its own ask ends withdrawn, bound to the new one; one spend; nothing open', async () => {
      await macBack()
      const old = await waitFor(async () => {
        const mine = asksOf(await macList(true), WHAT).find((a) => a.id === first.id)
        return mine && mine.status !== 'pending' ? mine : null
      }, 240_000, 'the Mac\'s own ask to end')
      expect(old.status).toBe('canceled')
      expect(String(old.canceledReason)).toContain(second.id)
      expect(old.consumedAt).toBeUndefined()
      await waitFor(async () => {
        const mine = asksOf(await macList(true), WHAT).find((a) => a.id === second.id)
        return mine?.status === 'approved' && typeof mine.consumedAt === 'string'
      }, 240_000, 'the Mac to show the companion\'s ask answered and used')
      await markerReachesS()
      expect(asksOf(await macList(true), WHAT).map((a) => a.id).sort()).toEqual([first.id, second.id].sort())
      expect(asksOf(await macList(), WHAT)).toEqual([])
      expect(asksOf(await phoneList(), WHAT)).toEqual([])
      // One spend across both stores, and the step ran once.
      expect(spends(companionStore(), WHAT).map((a) => a.id)).toEqual([second.id])
      expect(spends(macStore(), WHAT)).toEqual([])
      expect(macHeld(WHAT)).toEqual([])
      expect(ranTimes(NAME)).toBe(1)
      expect(toldOfApprovals()).toEqual([])
    }, 600_000)
  })

  describe('asked on the Mac, and answered on the phone while the Mac is away', () => {
    /** The companion's copy of the Mac's open asks (core/replication/kinds/open-asks.ts), read as a file. */
    const copied = (id: string): boolean => !!fileJson(path.join(world.companion.data, 'cache', 'replica', 'open-asks.json'))?.rows?.[id]
    const macAskOf = (id: string): Ask | undefined => macStore().find((a) => a.id === id)

    it('a command on the Mac itself: the phone opens the ask and approves it on the companion, and the Mac, back, lets the step through at once', async () => {
      const what = 'Publish the bakery opening hours'
      const made = await api(world.primary, '/api/v1/approvals', { method: 'POST', body: JSON.stringify({ what, detail: 'hours.html', timeout_ms: 600_000 }) })
      expect(made.status, made.text.slice(0, 400)).toBe(200)
      const { approval, waitToken } = made.json as { approval: Ask; waitToken: string }
      expect(ownerOfApprovalId(approval.id)).toBe('mac')
      await waitFor(() => copied(approval.id), 60_000, 'the companion to hold a copy of the ask')
      await macAway()

      const opened = await phone(`/api/v1/approvals/${approval.id}`)
      expect(opened.status, opened.text.slice(0, 400)).toBe(200)
      expect(opened.json.approval).toMatchObject({ id: approval.id, status: 'pending', what, digest: approval.digest })
      const tapped = Date.now()
      const yes = await tap(opened.json.approval, 'approve')
      expect(yes.status, yes.text.slice(0, 400)).toBe(200)
      expect(yes.json).toMatchObject({ waitsForMac: true, approval: { id: approval.id, status: 'approved' } })
      const again = await tap(opened.json.approval, 'approve')
      expect([again.status, again.json.code]).toEqual([409, 'already_approved'])
      expect(asksOf(await phoneList(), what)).toEqual([])
      expect(macAskOf(approval.id)?.status, 'the Mac has not heard it').toBe('pending')

      const woke = Date.now()
      await macBack()
      const rec = await waitFor(() => { const r = macAskOf(approval.id); return r && r.status !== 'pending' ? r : null }, 240_000, 'the Mac to record the answer')
      measured.awayAnswerToMacMs = since(woke)
      expect(rec).toMatchObject({ status: 'approved', answer: { decision: 'approve', device: { kind: 'iphone' } } })
      expect(Math.abs(Date.parse(rec.answer.at) - tapped), 'recorded at his tap').toBeLessThan(30_000)
      const waited = await api(world.primary, `/api/v1/approvals/${approval.id}/wait`, { method: 'POST', body: JSON.stringify({ token: waitToken, wait_ms: 0, reader: 'reader-live-1' }) })
      expect(waited.json, waited.text.slice(0, 400)).toMatchObject({ used: true, approval: { status: 'approved' } })
    }, 600_000)

    it('a command on a host: he taps the Mac\'s ask as soon as the companion answers, and its command goes on with that one tap', async () => {
      const name = 'tap-first'
      const what = 'Publish the marina changelog'
      const step = approveThenStep(name, what)
      const first = await waitFor(async () => asksOf(await macList(), what)[0] ?? null, 180_000, 'the ask on the Mac')
      await waitFor(() => copied(first.id), 60_000, 'the companion to hold a copy of the ask')
      await waitFor(() => companionHearsMac(), 120_000, 'the companion\'s own view to say the Mac answers, before it goes')
      await macGoes('asleep')
      const tapped = Date.now()
      const yes = await waitFor(async () => { const r = await tap(first, 'approve'); return r.status === 200 || r.status === 409 ? r : null }, 120_000, 'the tap to be taken')
      expect([200, 409], yes.text.slice(0, 400)).toContain(yes.status)
      expect(await ended(step)).toEqual({ code: APPROVE_EXIT.approved, signal: null })
      measured.tapFirstToExitMs = since(tapped)
      expect(ranTimes(name)).toBe(1)
      expect(asksOf(await phoneList(), what), 'nothing more is asked of him').toEqual([])
      const used = spends(companionStore(), what)
      expect(used).toHaveLength(1)
      expect(used[0]).toMatchObject({ supersedes: first.id, answer: { decision: 'approve', device: { kind: 'iphone' } } })

      await macBack()
      const old = await waitFor(() => { const r = macAskOf(first.id); return r?.status === 'canceled' ? r : null }, 240_000, 'the Mac to withdraw its own ask for the one that was used')
      expect(old).toMatchObject({ supersededBy: used[0].id })
      expect(spends(macStore(), what)).toEqual([])
      await markerReachesS()
      expect(ranTimes(name)).toBe(1)
      expect(toldOfApprovals()).toEqual([])
    }, 600_000)
  })

  describe('asked while the Mac is away, and denied', () => {
    const NAME = 'away-no'
    const WHAT = 'Delete the staging database of acme'
    let step: LiveStep
    let ask: Ask

    it('the phone denies it on the companion: the command ends denied and the step does not run', async () => {
      await macAway()
      step = approveThenStep(NAME, WHAT)
      ask = await askOnThePhone(WHAT)
      const no = await tap(ask, 'deny')
      expect(no.status, no.text.slice(0, 400)).toBe(200)
      expect(await ended(step)).toEqual({ code: APPROVE_EXIT.denied, signal: null })
      expect(lastWords(step)).toMatch(/^Denied /)
      expect(ranTimes(NAME)).toBe(0)
      expect(spends(companionStore(), WHAT)).toEqual([])
      expect(asksOf(await phoneList(), WHAT)).toEqual([])
    }, 600_000)

    it('the Mac continues: the one ask reads denied, nothing is open and nothing is asked again', async () => {
      await macBack()
      const mirror = await waitFor(async () => {
        const mine = asksOf(await macList(true), WHAT)
        return mine.length === 1 && mine[0].status === 'denied' ? mine[0] : null
      }, 240_000, 'the Mac to show the ask denied')
      expect(mirror).toMatchObject({ id: ask.id, owner: 'companion' })
      await markerReachesS()
      expect(asksOf(await macList(true), WHAT).map((a) => a.id)).toEqual([ask.id])
      expect(asksOf(await macList(), WHAT)).toEqual([])
      expect(asksOf(await phoneList(), WHAT)).toEqual([])
      expect(macStore().filter((a) => a.what === WHAT)).toEqual([])
      expect(macHeld(WHAT)).toEqual([])
      expect(spends(companionStore(), WHAT)).toEqual([])
      expect(ranTimes(NAME)).toBe(0)
      expect(toldOfApprovals()).toEqual([])
    }, 600_000)
  })

  describe('asked while the Mac is away, not answered until the Mac is back (the hand-back)', () => {
    const ON_PHONE = { name: 'hand-back-phone', what: 'Rotate the signing key of the acme build' }
    const AT_MAC = { name: 'hand-back-mac', what: 'Tag release 2.4 of the marina build' }
    const steps: Record<string, LiveStep> = {}
    const asks: Record<string, Ask> = {}

    /**
     * The waits of the command on `id` that went through the Mac and came back (the Mac's own log
     * names each call it answered for a host). A wait that was at the companion when the Mac took
     * the dev box back is answered there; the command's next one goes to the Mac, which relays it.
     */
    const waitsThroughTheMac = (id: string): number => world.primary.log.split('\n').filter((l) => l.includes(`POST /api/v1/approvals/${id}/wait`) && l.includes(`"origin":"host:${KEEPER}"`)).length

    it('both asks stay the companion\'s; the Mac, back, shows them open, and both commands still wait, now through the Mac', async () => {
      await macAway()
      for (const c of [ON_PHONE, AT_MAC]) steps[c.name] = approveThenStep(c.name, c.what)
      for (const c of [ON_PHONE, AT_MAC]) asks[c.name] = await askOnThePhone(c.what)
      const woke = Date.now()
      await macBack()
      for (const c of [ON_PHONE, AT_MAC]) {
        const mirror = await waitFor(async () => asksOf(await macList(), c.what)[0] ?? null, 240_000, `the Mac to show the companion's ask "${c.what}" open`)
        expect(mirror).toMatchObject({ id: asks[c.name].id, owner: 'companion', status: 'pending' })
        // One ask for the person on either box, and none of the Mac's own.
        expect(asksOf(await phoneList(), c.what).map((a) => a.id)).toEqual([asks[c.name].id])
        expect(macStore().filter((a) => a.what === c.what)).toEqual([])
      }
      // Each command's wait now takes the way through the Mac, which hands back what the companion's store says: still open.
      for (const c of [ON_PHONE, AT_MAC]) {
        await waitFor(() => waitsThroughTheMac(asks[c.name].id) > 0, 240_000, `a wait of the command on "${c.what}" to go through the Mac and come back`)
        expect(steps[c.name].exit()).toBeNull()
        expect(ranTimes(c.name)).toBe(0)
      }
      measured.handBackToRelayedWaitMs = since(woke)
    }, 600_000)

    it('the phone answers one on the companion: its command, still waiting, goes on with one spend', async () => {
      const { name, what } = ON_PHONE
      const tapped = Date.now()
      const yes = await tap(asks[name], 'approve')
      expect(yes.status, yes.text.slice(0, 400)).toBe(200)
      expect(await ended(steps[name])).toEqual({ code: APPROVE_EXIT.approved, signal: null })
      measured.handBackTapToExitMs = since(tapped)
      expect(lastWords(steps[name])).toMatch(/^Approved /)
      expect(ranTimes(name)).toBe(1)
      expect(spends(companionStore(), what).map((a) => a.id)).toEqual([asks[name].id])
      // The other command still waits.
      expect(steps[AT_MAC.name].exit()).toBeNull()
    }, 600_000)

    it('the person answers the other in the Mac\'s console: the Mac relays his answer to the companion, and that command goes on with one spend', async () => {
      const { name, what } = AT_MAC
      const shown = await waitFor(async () => asksOf(await macList(), what)[0] ?? null, 60_000, 'the open ask in the Mac\'s list')
      // What the console's page sends: a same-origin request of the person's own browser.
      const yes = await api(world.primary, `/api/v1/approvals/${shown.id}/answer`, {
        method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify({ decision: 'approve', digest: shown.digest, device: { name: 'Test Mac', kind: 'web' } }),
      })
      expect(yes.status, yes.text.slice(0, 400)).toBe(200)
      expect(yes.json.approval).toMatchObject({ id: asks[name].id, status: 'approved' })
      expect(await ended(steps[name])).toEqual({ code: APPROVE_EXIT.approved, signal: null })
      expect(lastWords(steps[name])).toMatch(/^Approved /)
      expect(ranTimes(name)).toBe(1)
      // The answer and the spend are in the companion's store; the Mac's own store never held the ask.
      expect(spends(companionStore(), what).map((a) => a.id)).toEqual([asks[name].id])
      expect(macStore().filter((a) => a.what === what)).toEqual([])
    }, 600_000)

    it('both read answered and used on the Mac, nothing is open, and S is told nothing', async () => {
      for (const c of [ON_PHONE, AT_MAC]) {
        await waitFor(async () => {
          const mine = asksOf(await macList(true), c.what)
          return mine.length === 1 && mine[0].status === 'approved' && typeof mine[0].consumedAt === 'string'
        }, 240_000, `the Mac to show "${c.what}" answered and used`)
      }
      await markerReachesS()
      for (const c of [ON_PHONE, AT_MAC]) {
        expect(asksOf(await macList(), c.what)).toEqual([])
        expect(asksOf(await phoneList(), c.what)).toEqual([])
        expect(macHeld(c.what)).toEqual([])
        expect(spends(companionStore(), c.what)).toHaveLength(1)
        expect(ranTimes(c.name)).toBe(1)
      }
      expect(toldOfApprovals()).toEqual([])
    }, 600_000)
  })
})

describe.skipIf(!liveWallsAvailable())('the experiment off: the dev box keeps a note of the step, and the Mac, back, tells the session once (real servers, real process manager)', () => {
  const NAME = 'kept-note'
  const WHAT = 'Push release 2.5 to origin'
  let step: LiveStep

  // The same cluster with nothing turned on: no experiment on either box, no capability named.
  beforeAll(() => setupTwinMac('wlo-', '', { stepCli: true, macConfig: ASK_ME }), 400_000)
  afterAll(async () => { keepEvidence('experiment-off'); await teardownTwinMac() }, 600_000)

  it('the Mac is up', () => macIsUp(), 400_000)

  it('asked while the Mac is away: nothing reaches the phone, the command ends "kept" and the step does not run', async () => {
    await macAway()
    const asked = Date.now()
    step = approveThenStep(NAME, WHAT)
    // The dev box first waits for a Walnut server within the call's own time (as through a restart), then keeps the note.
    expect(await ended(step, 400_000)).toEqual({ code: APPROVE_EXIT.pending, signal: null })
    measured.keptAskToExitMs = since(asked)
    expect(step.output()).toContain(HELD_MARK)
    expect(step.output()).toContain('your Mac is away, so nothing reached the person')
    expect(ranTimes(NAME)).toBe(0)
    // The companion keeps no ask, and the phone's list is the Mac's, which does not answer.
    const list = await phoneList()
    expect(list.status, list.text.slice(0, 300)).toBe(503)
    expect(asksOf(list, WHAT)).toEqual([])
    expect(companionStore()).toEqual([])
  }, 600_000)

  it('the Mac continues: S is told once to take the step again, and nothing was asked in its place', async () => {
    const woke = Date.now()
    await macBack()
    const told = () => inboxOf(world.devbox, S).filter((m) => m.includes('Take the same step again now, once'))
    await waitFor(() => told().length > 0, 300_000, 'S to be told to take the step again')
    measured.backToToldMs = since(woke)
    await markerReachesS()
    expect(told()).toHaveLength(1)
    expect(told()[0]).toContain('Your Mac is back')
    expect(told()[0]).toContain(WHAT)
    // A note, never an ask: the person's list is empty until S takes the step again.
    expect(macHeld(WHAT)).toHaveLength(1)
    expect(asksOf(await macList(true), WHAT)).toEqual([])
    expect(ranTimes(NAME)).toBe(0)
  }, 600_000)

  it('S takes the step again: the ask is the Mac\'s own, the phone answers it, and the step runs once', async () => {
    const again = approveThenStep(`${NAME}-again`, WHAT)
    const ask = await waitFor(async () => asksOf(await phoneList(), WHAT)[0] ?? null, 180_000, 'the ask on the phone\'s list')
    expect(ownerOfApprovalId(ask.id)).toBe('mac')
    expect(asksOf(await macList(), WHAT).map((a) => a.id)).toEqual([ask.id])
    const yes = await tap(ask, 'approve')
    expect(yes.status, yes.text.slice(0, 400)).toBe(200)
    expect(await ended(again)).toEqual({ code: APPROVE_EXIT.approved, signal: null })
    expect(ranTimes(`${NAME}-again`)).toBe(1)
    expect(ranTimes(NAME)).toBe(0)
    expect(spends(macStore(), WHAT).map((a) => a.id)).toEqual([ask.id])
    await markerReachesS()
    // Told once in all: the rerun's ask ended the note.
    expect(inboxOf(world.devbox, S).filter((m) => m.includes('Take the same step again now, once'))).toHaveLength(1)
  }, 600_000)
})
