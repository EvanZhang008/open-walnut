/**
 * One walk through the main Walnut's part of Settings > Remote Hosts on real servers, recorded for a person to watch
 * (docs/reference/leader-switch-hosts.md), in the shared world (A leads, B holds its copy). One desktop window at A's
 * address the whole time, at the Mac app's window size (1512 x 920), every step a click:
 *
 *   1. Remote Hosts: A is the main Walnut, B the standby copy;
 *   1a. what stays and what is to confirm (by the rehearsal, through the routes a task's Start and a plugin's Runs on
 *      row call): a session runs on the third host, and the Mail plugin is placed there; the third host runs no Walnut
 *      of its own, so it never reports the plugin and the leader keeps running it;
 *   2. B's menu, "Move main Walnut here...": the readiness check ends ready;
 *   3. "Switch to B...", the confirm (the downtime, then what moves, stays on its host, is to confirm and needs
 *      attention, from the server's plan): the switch starts; the rehearsal asks its cancel through the route Request
 *      cancellation calls, at its handover (under a second here, shorter than a click; the key's own click is the stub
 *      spec's, remote-hosts-leader-switch.spec.ts); the window reads Cancelled, A leads on;
 *   4. the readiness check again, then a switch to B the command started, stopped right after its handover (its kill
 *      point): the window shows it under B's row with its steps; "Recheck and resume" clicked: it goes on, the page
 *      says what it last heard while A stops, and how long Walnut has been down, counted each second; then A's
 *      console stands on its address and the same window reads B;
 *   5. the old window after the switch: B named as the main Walnut (never "This computer"); "Switched" under Hosts
 *      with the downtime, what moved under B's row, closed; B's own host row folded into its row ("Reached from other
 *      machines");
 *   6. the automatic takeover (turned on at B by the rehearsal, after a ready check of A; A's watch running): its wait
 *      changed from the window (saved, A still on the old value until its next verified copy, then in use there), its
 *      copy limit changed with the answer dropped on its way back (the recording's one fault: the server saved it, the
 *      window reads it back; that read held 3 s so the words can be read); then turned off from the window, read back
 *      from A's watch; the window says it cannot turn it back on;
 *   7. A's standby copy stopped from A's Details, read back the same way;
 *   8. then a phone (390 x 844, a caller off the machine) reads the main Walnut's page, read only.
 *
 * Run only when named (`--only tour`), with LEADER_HOSTS_BROWSER=<dir>; it stops the copy, so it runs last. The
 * one-way gate of a Mac-shaped leader is the `mac-shaped` world's own walk (`--only tour,mac-shaped`).
 */
import path from 'node:path'
import YAML from 'yaml'
import type { Page } from '@playwright/test'
import { Walk } from './hosts-view-browser.js'
import type { StandbyRecoveryKit } from './standby-recovery-rehearsal.js'
import type { RehearsalWatch } from './standby-stop-rehearsal.js'
import type { Machine } from './world.js'

export interface TourKit extends StandbyRecoveryKit {
  /** A machine's standby watch, as its service runs it (machine-ops.ts startWatch). */
  startWatchOn(m: Machine): Promise<RehearsalWatch>
  /** A file on a machine's disk, or null. */
  readText(m: Machine, file: string): Promise<string | null>
  /** The third host's key (a host of the leader that never leads, a daemon only). */
  third: string
  /** A session on the third host started through `m` for a task, once its first answer is in. */
  sessionOnThird(m: Machine, taskId: string, message: string): Promise<{ sid: string; ok: boolean; why?: string }>
}

/** The plugin the walk places on the third host (the IMAP Mail plugin it depends on goes with it: both are listed). */
const PLACED = { id: 'mail', name: 'Mail' }

/** How long the recording stays on a state, for a person to read it; a gate's words stay longer. */
const HOLD_MS = 2_500
const GATE_MS = 5_000

type Section = Record<string, unknown> & { machines?: Array<Record<string, unknown>> }

/** A machine's leader_switch section as its config.yaml holds it. */
async function sectionOf(k: TourKit, m: Machine): Promise<Section> {
  const text = await k.readText(m, path.join(m.home, 'config.yaml'))
  const doc = text ? YAML.parse(text) as Record<string, unknown> : {}
  return { ...(doc.leader_switch as Section ?? {}) }
}

/** The section written whole, as the page writes it (routes/config.ts: a page write replaces the section). */
function writeSection(k: TourKit, m: Machine, section: Section) {
  return k.api(m, 'PUT', '/api/config', { leader_switch: section }, undefined, { 'sec-fetch-mode': 'cors' })
}

const head = (p: Page) => p.getByTestId('rh-switch-head').innerText().then((t) => t.trim()).catch(() => '')
const phase = (p: Page) => p.getByTestId('rh-switch-panel').getAttribute('data-switch-phase').catch(() => null)
const waitPhase = (p: Page, phases: string[], ms: number) => p.waitForFunction((want) => want.includes(document.querySelector('[data-testid="rh-switch-panel"]')?.getAttribute('data-switch-phase') ?? ''), phases, { timeout: ms })

/** The standby row's menu opens the readiness check; it ends ready, "Switch to ..." offered. */
async function checkReady(walk: Walk, host: string): Promise<string> {
  const p = walk.page
  await walk.row(host).getByTestId('rh-row-more').click()
  await p.getByRole('menuitem', { name: 'Move main Walnut here...' }).click()
  await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 10_000 })
  await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
  const text = (await p.getByTestId('rh-leader-head').innerText()).trim()
  if (!/^Checked .+\. Ready: /.test(text)) throw new Error(`head: ${text}`)
  await p.getByTestId('rh-leader-panel').scrollIntoViewIfNeeded()
  return text
}

/** A switch the command started on the leader of the moment to the other machine, stopped right after its handover. */
async function stoppedSwitch(k: TourKit, label: string): Promise<SwitchRecord | null> {
  await k.caughtUp(label)
  const r = await k.switchCmdWith(['--to', k.other.id], { WALNUT_LEADER_SWITCH_KILL_AT: 'after-handover' })
  const halted = r.code === 4 && (r.state?.step === 'handover' || r.state?.step === 'stop-source')
  k.c.add(`${label}: a switch the command started to ${k.other.id} stopped right after its handover (its record not ended)`, halted, `exit ${r.code}; step ${r.state?.step}`)
  return halted ? r.state as SwitchRecord : null
}

type SwitchRecord = { id?: string; step?: string; rollbackWhy?: string }

/** A switch's record on a home once it ended (done or rolled back), or null. */
function ended(k: TourKit, home: string, id: string | undefined): Promise<SwitchRecord | null> {
  return k.waitFor('the switch to end', async () => {
    const s = await k.switchState(home) as SwitchRecord | null
    return s && s.id === id && (s.step === 'done' || s.step === 'rolled-back') ? s : null
  }, 600_000, 1_000).catch(() => null)
}

/** The page reads its facts every 15 s; Refresh asks at once. */
async function refresh(walk: Walk): Promise<void> {
  const r = walk.page.getByRole('button', { name: 'Refresh', exact: true })
  if (await r.isVisible().catch(() => false)) await r.click().catch(() => {})
}

export async function tour(k: TourKit, label: string): Promise<void> {
  const { c } = k
  const out = process.env.LEADER_HOSTS_BROWSER
  if (!c.add(`${label}: runs with LEADER_HOSTS_BROWSER=<dir> (it is a recording)`, !!out)) return
  const A = k.leader
  const B = k.other
  const dir = path.join(out!, label, 'chromium')
  const walk = new Walk({ c, url: `http://127.0.0.1:${A.port}/`, label }, dir, false)
  const hold = (ms = HOLD_MS) => walk.page.waitForTimeout(ms)
  const videos: string[] = []
  let watch: RehearsalWatch | null = null

  try {
    await walk.open()
    const p = walk.page
    // The world's own notice (its companion runs no sessions) comes with the first reads: closed before the walk.
    await p.locator('#root').waitFor({ state: 'attached', timeout: 120_000 })
    await p.locator('[role="alert"], [role="status"]').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
    await walk.closeNotices()
    if (!await walk.step('1. Remote Hosts: this machine is the main Walnut, the other one holds the standby copy', async () => {
      await walk.toRemoteHosts()
      await walk.closeNotices()
      await walk.row(B.id).getByText('Standby copy', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
      await walk.shot('01-main-and-standby')
      await hold()
      const places = JSON.stringify((await k.api(A, 'GET', '/api/leader-hosts')).json?.witnessPlaces)
      return `${(await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')}; the witness places: ${places}`
    })) return

    // 1a. What stays on its host and what is to confirm, made before the readiness check reads them for its plan.
    const H = k.third
    const task = await k.api(A, 'POST', '/api/tasks', { title: 'Work on the third host', project: 'Rehearsal' })
    const there = await k.sessionOnThird(A, task.json?.task?.id, 'tour on the third host')
    // A page write replaces the section whole: the experiments already on stay on.
    const doc = YAML.parse(await k.readText(A, path.join(A.home, 'config.yaml')) ?? '') as { experimental?: Record<string, unknown> } | null
    const experiment = await k.api(A, 'PUT', '/api/config', { experimental: { ...(doc?.experimental ?? {}), plugin_backend_on_host: true } }, undefined, { 'sec-fetch-mode': 'cors' })
    const pick = await k.api(A, 'PUT', `/api/plugin-runtime/${PLACED.id}/jobs/run-on`, { runOn: H }, undefined, { 'sec-fetch-mode': 'cors' })
    const placed = c.add(`${label}: a session runs on ${H} and the ${PLACED.name} plugin is placed on ${H}, which runs no Walnut to report it (the routes Start and the plugin's Runs on row call)`,
      there.ok && experiment.status < 300 && pick.status === 200, `session ${there.sid || there.why}; experiment ${experiment.status}; pick ${pick.status} ${JSON.stringify(pick.json ?? null).slice(0, 200)}`)

    await k.caughtUp(`${label} switch`)
    if (!await walk.step('2. the standby row\'s menu runs the readiness check, which ends ready', async () => {
      const t = await checkReady(walk, B.id)
      await walk.shot('02-ready')
      await hold()
      return t
    })) return

    // 3. Cancel once: started by clicks, the cancel asked at its handover through the route the key calls.
    let started: string | null = null
    let confirm = ''
    let asked: Promise<void> = Promise.resolve()
    if (!await walk.step('3. Switch to ..., the confirm: it starts; the cancel asked at its handover; the window reads Cancelled', async () => {
      await p.getByTestId('rh-leader-switch').click()
      const dlg = p.getByRole('dialog')
      await dlg.waitFor({ state: 'visible', timeout: 10_000 })
      const groups = (await dlg.locator('[data-testid^="rh-switch-confirm-"]').allInnerTexts()).map((g) => g.replace(/\s+/g, ' ').trim())
      const wants = [/^Moves The CEO and your routines/, /^Needs attention .*An agent that cannot move keeps working on /]
      if (placed) wants.push(new RegExp(`^Stays on its host Sessions on ${H}`), new RegExp(`^To confirm .*\\bThe ${PLACED.name} plugin: placed on ${H}, it runs on ${B.id} until ${H} reports it`))
      for (const want of wants) {
        if (!groups.some((g) => want.test(g))) throw new Error(`the confirm misses ${want}: ${groups.join(' | ')}`)
      }
      confirm = groups.filter((g) => /^(Moves|Stays on its host|To confirm|Needs attention) /.test(g)).join(' | ')
      await walk.shot('03a-confirm')
      await hold(GATE_MS)
      await dlg.getByTestId('rh-switch-confirm-attention').scrollIntoViewIfNeeded().catch(() => {})
      await walk.shot('03a2-confirm-groups')
      await hold(GATE_MS)
      const posted = p.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/leader-hosts/switch', { timeout: 30_000 })
      await dlg.getByRole('button', { name: `Switch to ${B.id}`, exact: true }).click()
      started = ((await (await posted).json()) as { switchId?: string }).switchId ?? null
      asked = (async () => {
        const st = await k.waitFor(`${label}: the clicked switch to write its record`, async () => {
          const x = await k.switchState(A.home) as SwitchRecord | null
          return x?.id === started ? x : null
        }, 120_000, 50).catch(() => null)
        const r = st ? await k.api(A, 'POST', '/api/leader-hosts/switch/cancel', {}) : null
        c.add(`${label}: the cancel of the clicked switch is taken (202) at its handover`, r?.status === 202, `at ${st?.step}: ${r?.status} ${JSON.stringify(r?.json)}`)
      })()
      await p.getByTestId('rh-switch-panel').waitFor({ state: 'visible', timeout: 15_000 })
      await p.getByTestId('rh-switch-panel').scrollIntoViewIfNeeded()
      await walk.shot('03b-started')
      await waitPhase(p, ['cancelled', 'not-cancelled', 'rolled-back'], 300_000)
      await p.waitForFunction(() => /runs on .+ again\.$|took over before/.test(document.querySelector('[data-testid="rh-switch-head"]')?.textContent ?? ''), null, { timeout: 120_000 }).catch(() => {})
      await p.getByTestId('rh-switch-panel').scrollIntoViewIfNeeded()
      await walk.shot('03c-cancelled')
      await hold(GATE_MS)
      const ph = await phase(p)
      if (ph !== 'cancelled') throw new Error(`${ph}: ${await head(p)}`)
      return `${started}: ${await head(p)}; the confirm's groups: ${confirm}`
    })) return
    await asked
    const cancelled = await ended(k, A.home, started ?? undefined)
    if (!c.add(`${label}: the cancel rolled the clicked switch back (cancelled by hand)`, cancelled?.step === 'rolled-back' && cancelled.rollbackWhy === 'cancelled by hand', JSON.stringify(cancelled).slice(0, 300))) return
    if (!await k.oneLeader(`${label} cancelled`, A)) return
    await walk.step('the cancelled switch\'s view closes', async () => {
      await p.getByTestId('rh-switch-close').click()
      await p.getByTestId('rh-switch-panel').waitFor({ state: 'detached', timeout: 10_000 })
    })

    // 4. Resume: the readiness check again (a resume before the commit passes the start's gate), then a stopped switch.
    await k.caughtUp(`${label} resume`)
    if (!await walk.step('4a. the readiness check again: ready', async () => {
      const t = await checkReady(walk, B.id)
      await walk.shot('04a-ready-again')
      await hold()
      await p.getByTestId('rh-leader-close').click()
      return t
    })) return
    const stopped = await stoppedSwitch(k, `${label} resume`)
    if (!stopped) return
    if (!await walk.step('4b. the stopped switch shows under its row with its steps; Recheck and resume clicked: it goes on, and the page says what it last heard while this server stops', async () => {
      const resume = p.getByTestId('rh-switch-resume')
      for (let i = 0; i < 20 && !(await resume.isVisible().catch(() => false)); i++) { await refresh(walk); await p.waitForTimeout(3_000) }
      await p.getByTestId('rh-switch-panel').scrollIntoViewIfNeeded()
      await walk.shot('04b-stopped')
      await hold(GATE_MS)
      await resume.click()
      await waitPhase(p, ['running', 'no-update'], 120_000).catch(() => {})
      await walk.shot('04c-resumed')
      await waitPhase(p, ['no-update'], 300_000)
      await walk.shot('04d-no-update')
      await hold()
      return await head(p)
    })) return
    // The downtime (from the switch stop on, counted from this page's first failed read): said and counted each second
    // while the page cannot read the new leader yet. It lasts only while A's console has not taken the address.
    await walk.step('4c. while Walnut is down: how long, counted each second', async () => {
      const downNow = () => p.evaluate(() => /Walnut has been down (\d+) (s|min)/.exec(document.body.innerText)?.[0] ?? null)
      await p.waitForFunction(() => /Walnut has been down \d+ (s|min)/.test(document.body.innerText), null, { timeout: 60_000 })
      const first = await downNow()
      await walk.shot('04e-down')
      await p.waitForTimeout(2_100)
      const later = await downNow()
      if (later && later === first) throw new Error(`not counted: ${first} then ${later}`)
      return `${first} -> ${later ?? '(the page reads the new leader again)'}`
    })
    const through = await ended(k, A.home, stopped.id)
    if (!c.add(`${label}: the switch resumed from the window goes through to ${B.id}`, through?.step === 'done', JSON.stringify(through).slice(0, 300))) return
    if (!await k.oneLeader(`${label} resumed`, B)) return
    k.switched()

    if (!await walk.step('5. the same window, now through this machine\'s console: the main Walnut named by its machine, its own host row folded into its row', async () => {
      const local = walk.row('__local__')
      for (let i = 0; i < 40; i++) {
        const t = (await local.innerText().catch(() => '')) ?? ''
        if (/Your main Walnut/.test(t) && t.startsWith(B.id)) break
        const again = p.getByTestId('rh-switch-connection')
        if (await again.isVisible().catch(() => false)) await again.click().catch(() => {})
        await p.waitForTimeout(3_000)
      }
      const close = p.getByTestId('rh-switch-close')
      if (await close.isVisible().catch(() => false)) await close.click().catch(() => {})
      const text = await local.innerText()
      if (/This (computer|Mac)/.test(text) || !/Your main Walnut/.test(text)) throw new Error(`the local row: ${text.replace(/\n/g, ' | ')}`)
      await walk.closeNotices()
      await p.getByTestId('rh-leader-hosts').scrollIntoViewIfNeeded()
      await walk.shot('05a-after-switch')
      await hold(GATE_MS)
      return text.split('\n')[0]!.trim()
    })) return

    await walk.step('5a. Switched: the Hosts line with how long Walnut was down, what moved under the main Walnut\'s row; Close hides it', async () => {
      const panel = p.getByTestId('rh-switched-panel')
      for (let i = 0; i < 10 && !(await panel.isVisible().catch(() => false)); i++) { await refresh(walk); await p.waitForTimeout(3_000) }
      const line = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      if (!/Switched/.test(line) || !/Walnut was down \d+ (s|min)/.test(line)) throw new Error(`the Hosts line: ${line}`)
      await p.getByTestId('rh-leader-hosts').scrollIntoViewIfNeeded()
      await walk.shot('05b-switched')
      await hold()
      await panel.scrollIntoViewIfNeeded()
      await walk.shot('05c-what-moved')
      await hold(GATE_MS)
      const rows = (await p.getByTestId('rh-switched-rows').innerText()).replace(/\n/g, ' | ')
      // The rows' words, one line each, blank lines between: " |  | ".
      const kept = placed ? [new RegExp(`Stayed on its host[ |]*Sessions on ${H}`), new RegExp(`To confirm[ |]*.*\\bThe ${PLACED.name} plugin is placed on ${H}; it runs here until ${H} reports it running`)] : []
      for (const want of [/Moved/, ...kept]) if (!want.test(rows)) throw new Error(`the rows miss ${want}: ${rows}`)
      await p.getByTestId('rh-switched-close').click()
      await panel.waitFor({ state: 'detached', timeout: 10_000 })
      const after = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      if (/Switched/.test(after)) throw new Error(`still Switched: ${after}`)
      await walk.shot('05d-switched-closed')
      await hold()
      return `${line}; ${rows}; closed: ${after}`
    })

    if (!await walk.step('5b. its Details: B\'s own host row folded into its row ("Reached from other machines")', async () => {
      const local = walk.row('__local__')
      const name = (await local.innerText()).split('\n')[0]!.trim()
      await local.getByRole('button', { name: `More for ${name}` }).click()
      await p.getByRole('menuitem', { name: 'Details' }).click()
      const reached = p.getByTestId('rh-details-part-reached')
      await reached.waitFor({ state: 'visible', timeout: 15_000 })
      if ((await reached.getAttribute('aria-expanded')) !== 'true') await reached.click()
      await p.getByTestId('own-host-row').waitFor({ state: 'visible', timeout: 10_000 })
      await p.locator('[data-part="status"]').first().scrollIntoViewIfNeeded()
      await walk.shot('05e-details-status')
      await hold()
      await p.getByTestId('own-host-row').scrollIntoViewIfNeeded()
      await walk.shot('05f-own-row-folded')
      await hold(GATE_MS)
      const status = (await p.locator('[data-part="status"]').first().innerText()).replace(/\n/g, ' | ')
      await local.getByRole('button', { name: `More for ${name}` }).click()
      await p.getByRole('menuitem', { name: /details/i }).click()
      return `${name}; ${status.slice(0, 200)}`
    })) return

    // 6. The automatic takeover, turned on at the new leader by the rehearsal (after a ready check, as the server asks), the standby's watch running.
    const check = await k.api(B, 'POST', '/api/leader-hosts/check', { host: A.id })
    const checkId = check.json?.check?.id as string | undefined
    const verdict = await k.waitFor(`${label}: the readiness check of ${A.id}`, async () => {
      const g = await k.api(B, 'GET', '/api/leader-hosts/check')
      return g.json?.check?.id === checkId && g.json.check.finishedAt ? String(g.json.check.verdict) : null
    }, 300_000, 1_000).catch(() => null)
    const sb = await sectionOf(k, B)
    const on = await writeSection(k, B, { ...sb, takeover: { enabled: true, after_s: 600, max_behind_s: 300 } })
    if (!c.add(`${label}: the automatic takeover turned on at ${B.id} (its check ${verdict})`, on.status === 200, `${on.status} ${JSON.stringify(on.json).slice(0, 300)}`)) return
    watch = await k.startWatchOn(A)
    const sw = p.getByTestId('rh-main-takeover-switch')
    if (!await walk.step('6. More settings, Main Walnut: the takeover is on', async () => {
      const toggle = p.getByTestId('remote-hosts-more-toggle')
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
      for (let i = 0; i < 20 && !(await sw.isChecked().catch(() => false)); i++) { await refresh(walk); await p.waitForTimeout(3_000) }
      await p.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
      await walk.shot('06a-takeover-on')
      await hold(GATE_MS)
      return await p.getByTestId('rh-main-takeover-help').innerText()
    })) return

    await walk.step('6a. while it is on, its wait changed here (30 min): saved, the standby on the old value until its next verified copy, then in use there; the copy limit (15 min) with the answer dropped on its way back (the recording drops it after the server saved): the page reads it back', async () => {
      const waitHelp = () => p.getByTestId('rh-main-limit-after-help').innerText().then((t) => t.trim())
      await p.getByTestId('rh-main-limit-after').scrollIntoViewIfNeeded()
      const was = await waitHelp()
      await walk.shot('06b-limits')
      await hold()
      await p.getByTestId('rh-main-limit-after-1800').click()
      await p.waitForFunction(() => /^Saved: 30 min\./.test(document.querySelector('[data-testid="rh-main-limit-after-help"]')?.textContent?.trim() ?? ''), null, { timeout: 30_000 })
      const pending = await waitHelp()
      await walk.shot('06c-wait-saved')
      await hold(GATE_MS)
      for (let i = 0; i < 24 && !/^Saved and in use on /.test(await waitHelp()); i++) {
        if (i % 3 === 0) await k.caughtUp(`${label} wait in use ${i}`)
        await refresh(walk)
        await p.waitForTimeout(5_000)
      }
      const inUse = await waitHelp()
      if (!/^Saved and in use on .+: 30 min\.$/.test(inUse)) throw new Error(`the wait: ${pending} then ${inUse}`)
      await walk.shot('06d-wait-in-use')
      await hold(GATE_MS)
      // The one fault of the walk: the save reaches the server, its answer is dropped before the window reads it; the
      // page's read back after it is held 3 s so "Couldn't confirm the save" can be read (a delay, not a stand-in).
      const route = '**/api/leader-hosts/setup/takeover-limits'
      const facts = /\/api\/leader-hosts(\?.*)?$/
      let reached = 0
      let slow = false
      await p.route(facts, async (r) => {
        if (slow && r.request().method() === 'GET') { slow = false; await new Promise((done) => setTimeout(done, 3_000)) }
        await r.continue()
      })
      await p.route(route, async (r) => { const res = await r.fetch().catch(() => null); if (res) reached = res.status(); slow = true; await r.abort('failed') })
      const alert = p.getByTestId('rh-main-walnut').getByRole('alert')
      const behindHelp = p.getByTestId('rh-main-limit-behind-help')
      let lostWords = ''
      try {
        await p.getByTestId('rh-main-limit-behind').scrollIntoViewIfNeeded()
        await p.getByTestId('rh-main-limit-behind-900').click()
        await alert.filter({ hasText: "Couldn't confirm the save" }).waitFor({ state: 'visible', timeout: 30_000 })
        lostWords = (await alert.innerText()).trim()
        await walk.shot('06e-save-not-confirmed')
        await p.waitForFunction(() => /reading it back shows it saved/.test(document.querySelector('[data-testid="rh-main-limit-behind-help"]')?.textContent ?? ''), null, { timeout: 60_000 })
      } finally { await p.unroute(route); await p.unroute(facts) }
      if (await alert.count()) throw new Error(`an error stays after the read back: ${await alert.innerText()}`)
      const readBack = (await behindHelp.innerText()).trim()
      // The pick's capsule slides for a moment (utils/selection-slide.ts); the shot is of the row at rest.
      await p.waitForTimeout(1_000)
      const rest = await p.evaluate(() => {
        const row = document.querySelector('[data-testid="rh-main-limit-behind"]')
        return { checked: [...(row?.querySelectorAll('[aria-checked="true"]') ?? [])].map((e) => e.textContent), sliding: row?.querySelectorAll('.wn-slide-thumb, [data-slide-from], [data-slide-to]').length ?? 0, focus: document.activeElement?.textContent ?? null }
      })
      await walk.shot('06f-read-back')
      await hold(GATE_MS)
      const t = (await sectionOf(k, B)).takeover as Record<string, unknown> | undefined
      if (t?.after_s !== 1_800 || t?.max_behind_s !== 900) throw new Error(`config.yaml: ${JSON.stringify(t)}`)
      return `${was} -> ${pending} -> ${inUse}; the limit's answer dropped (the server answered ${reached}): "${lostWords}" then "${readBack}"; at rest ${JSON.stringify(rest)}; config.yaml takeover ${JSON.stringify(t)}`
    })

    await walk.step('6b. turned off from the window, read back from the standby\'s watch; it cannot be turned on here', async () => {
      await p.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
      const before = await p.getByTestId('rh-main-takeover-help').innerText()
      await sw.click()
      // The standby's watch reads the change when the next copy arrives (a write on the main Walnut, then its batch);
      // Check again asks the page to read its answer.
      const help = p.getByTestId('rh-main-takeover-help')
      for (let i = 0; i < 30 && !/^Off\b/.test((await help.innerText().catch(() => '')).trim()); i++) {
        if (i === 1) await walk.shot('06g-turned-off-here')
        if (i % 3 === 0) await k.caughtUp(`${label} takeover off ${i}`)
        const again = p.getByTestId('rh-main-walnut').getByRole('button', { name: 'Check again' })
        if (await again.isVisible().catch(() => false)) await again.click().catch(() => {})
        await p.waitForTimeout(10_000)
      }
      await p.waitForFunction(() => /^Off\b/.test(document.querySelector('[data-testid="rh-main-takeover-help"]')?.textContent?.trim() ?? ''), null, { timeout: 10_000 })
      if (await sw.isChecked()) throw new Error('still on')
      await p.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
      await walk.shot('06h-takeover-off')
      await hold(GATE_MS)
      const places = JSON.stringify((await k.api(B, 'GET', '/api/leader-hosts')).json?.witnessPlaces)
      return `${before} -> ${await p.getByTestId('rh-main-takeover-help').innerText()}; ${(await p.getByTestId('rh-main-walnut').innerText()).split('\n').slice(0, 3).join(' | ')}; the witness places: ${places}`
    })

    await walk.step('7. the standby copy stopped from its host\'s Details, read back from its watch', async () => {
      await walk.row(A.id).scrollIntoViewIfNeeded()
      await walk.row(A.id).getByTestId('rh-row-more').click()
      await p.getByRole('menuitem', { name: 'Details' }).click()
      const part = p.getByTestId('rh-details-part-this-host')
      await part.waitFor({ state: 'visible', timeout: 15_000 })
      if (await part.getAttribute('aria-expanded') !== 'true') await part.click()
      const stop = p.getByTestId(`rh-standby-stop-${A.id}`)
      await stop.waitFor({ state: 'visible', timeout: 30_000 })
      await stop.scrollIntoViewIfNeeded()
      await walk.shot('07a-standby')
      await hold()
      await stop.click()
      await walk.shot('07b-confirm')
      await hold()
      await p.getByTestId(`rh-standby-stop-confirm-${A.id}-remove`).click()
      const said = p.getByTestId(`rh-standby-stopped-${A.id}`)
      await said.waitFor({ state: 'visible', timeout: 180_000 })
      await said.scrollIntoViewIfNeeded()
      await walk.shot('07c-stopped')
      await hold(GATE_MS)
      return await said.innerText()
    })
    await walk.step('no page error', async () => {
      if (walk.errors.length) throw new Error(walk.errors.join(' | ').slice(0, 400))
    })
  } finally {
    await watch?.end().catch(() => {})
    const mp4 = await walk.close('tour-desktop').catch(() => null)
    if (mp4) videos.push(mp4)
  }

  // 8. A phone: the main Walnut's page, read only.
  const phone = new Walk({ c, url: `http://127.0.0.1:${B.port}/`, label }, path.join(dir, 'phone'), true)
  try {
    await phone.open()
    const p = phone.page
    await phone.step('8. a phone reads the main Walnut\'s page, read only: no move offered', async () => {
      await phone.toRemoteHosts()
      await phone.closeNotices()
      const line = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      if (/\bthis (computer|Mac)\b/i.test(line)) throw new Error(`the phone's line: ${line}`)
      await p.getByTestId('rh-leader-hosts').scrollIntoViewIfNeeded()
      await phone.shot('08a-phone')
      await p.waitForTimeout(GATE_MS)
      const more = phone.row(A.id).getByTestId('rh-row-more')
      if (await more.count()) {
        await more.tap()
        await p.waitForTimeout(800)
        const items = await p.getByRole('menuitem').allInnerTexts()
        await phone.shot('08b-phone-menu')
        await p.waitForTimeout(HOLD_MS)
        await p.keyboard.press('Escape')
        if (items.some((t) => /Move main Walnut here/.test(t))) throw new Error(`items: ${items.join(' | ')}`)
      }
      return line
    })
  } finally {
    const mp4 = await phone.close('tour-phone').catch(() => null)
    if (mp4) videos.push(mp4)
  }
  k.log(`${label}: recordings ${videos.join(' ')}`)
}
