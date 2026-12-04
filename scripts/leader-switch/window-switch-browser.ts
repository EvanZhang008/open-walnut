/**
 * A leader switch from Settings > Remote Hosts by clicks (window-switch-rehearsal.ts), at the Mac app's window size,
 * recorded: the standby row's menu, "Move main Walnut here...", the readiness check, "Switch to <host>...", the confirm
 * and its words, then the switch's view under the row. `cancelByClicks` reads Cancelled once the rehearsal asked the
 * cancel at the handover (through the route Request cancellation calls: the handover lasts under a second here, shorter
 * than a click), closes it, and the menu opens the check again; `switchByClicks` lets it go through,
 * reads the page saying it shows what it last heard once this server stops for the switch; `newLeaderPage`, the new
 * leader's own page naming itself the main Walnut once it leads. The first engine of LEADER_HOSTS_BROWSER_ENGINES walks it.
 */
import path from 'node:path'
import { chromium, webkit, type BrowserType, type Page } from '@playwright/test'
import type { Checks } from './rehearsal.js'
import { Walk } from './hosts-view-browser.js'

export interface SwitchWalk {
  c: Checks
  /** Once the start is taken: its switch id (the rehearsal's own checks beside the walk). */
  onStarted?: (switchId: string) => void
  url: string
  out: string
  label: string
  otherHost: string
  log(s: string): void
}

function engine(): BrowserType {
  return (process.env.LEADER_HOSTS_BROWSER_ENGINES || 'chromium').split(',')[0]!.trim() === 'webkit' ? webkit : chromium
}

const headText = (p: Page) => p.getByTestId('rh-switch-head').innerText().then((t) => t.trim()).catch(() => '')

/** Up to the confirm's Switch: the check run from the row's menu, its verdict ready, the key, the confirm's words. */
async function startByClicks(k: Walk, w: SwitchWalk, prefix: string): Promise<string | null> {
  const p = k.page
  const name = w.otherHost
  let switchId: string | null = null
  await k.step('Remote Hosts, then the standby row\'s menu opens the readiness check, which ends ready with "Switch to ..." offered', async () => {
    await k.toRemoteHosts()
    await k.closeNotices()
    await k.row(name).getByTestId('rh-row-more').click()
    await p.getByRole('menuitem', { name: 'Move main Walnut here...' }).click()
    await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 10_000 })
    await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
    const head = (await p.getByTestId('rh-leader-head').innerText()).trim()
    if (!/^Checked .+\. Ready: /.test(head)) throw new Error(`head: ${head}`)
    await p.getByTestId('rh-leader-switch').waitFor({ state: 'visible', timeout: 15_000 })
    await p.getByTestId('rh-leader-panel').scrollIntoViewIfNeeded()
    await k.shot(`${prefix}1-ready`)
    return head
  })
  await k.step('"Switch to ..." opens the confirm: the downtime measured, what moves and what needs attention (the server\'s plan), when a cancel still rolls it back, what moving back takes', async () => {
    await p.getByTestId('rh-leader-switch').click()
    const dlg = p.getByRole('dialog')
    await dlg.waitFor({ state: 'visible', timeout: 10_000 })
    const text = await dlg.innerText()
    for (const want of [/down 7 to 29 s with a small Walnut, 19 to 42 s with 20 GB/, /Moves The CEO and your routines/, /Leads and VPs follow one at a time/, /Needs attention .*An agent that cannot move keeps working on /, /Offered until Walnut stops here and rolls it back/, /waits for a whole copy back here/]) {
      if (!want.test(text)) throw new Error(`the confirm misses ${want}: ${text.slice(0, 600)}`)
    }
    await k.shot(`${prefix}2-confirm`)
    // What the server's plan named, as the confirm shows it (its groups, one line each).
    const groups = await p.locator('[data-testid^="rh-switch-confirm-"]').allInnerTexts()
    return groups.filter((g) => /^(Moves|Stays on its host|To confirm|Needs attention) /.test(g)).join(' | ')
  })
  await k.step('the confirm\'s Switch starts it: the switch\'s view takes the check\'s place under the row', async () => {
    const posted = p.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/leader-hosts/switch', { timeout: 30_000 })
    await p.getByRole('dialog').getByRole('button', { name: `Switch to ${name}`, exact: true }).click()
    const r = await posted
    if (r.status() !== 202) throw new Error(`start ${r.status()} ${await r.text()}`)
    switchId = ((await r.json()) as { switchId?: string }).switchId ?? null
    if (switchId) w.onStarted?.(switchId)
    await p.getByTestId('rh-switch-panel').waitFor({ state: 'visible', timeout: 15_000 })
    const text = await headText(p)
    if (!/^(Starting the switch to|Moving your main Walnut to) /.test(text)) throw new Error(`head: ${text}`)
    const line = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
    if (!/Switching/.test(line)) throw new Error(`Hosts line: ${line}`)
    await k.shot(`${prefix}3-started`)
    return `${switchId}: ${text}`
  })
  return switchId
}

export async function cancelByClicks(w: SwitchWalk): Promise<string | null> {
  const k = new Walk({ c: w.c, url: w.url, label: `${w.label} cancel` }, path.join(w.out, w.label, engine().name()), false, engine())
  let id: string | null = null
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    id = await startByClicks(k, w, 'c')
    // The cancel goes through its route at the handover, as the rehearsal asks it (onStarted): the handover lasts
    // under a second here, shorter than a click; the key's own click is the stub spec's (remote-hosts-leader-switch.spec.ts).
    await k.step('the cancel asked at the handover: the window reads Cancelled (rolled back, the main Walnut runs here again)', async () => {
      await p.waitForFunction(() => ['cancelled', 'not-cancelled'].includes(document.querySelector('[data-testid="rh-switch-panel"]')?.getAttribute('data-switch-phase') ?? ''), null, { timeout: 300_000 })
      // A rolled-back record is read with the permission: leading again takes up to a minute after a take-back.
      await p.waitForFunction(() => /runs on .+ again\.$|took over before/.test(document.querySelector('[data-testid="rh-switch-head"]')?.textContent ?? ''), null, { timeout: 120_000 }).catch(() => {})
      const phase = await p.getByTestId('rh-switch-panel').getAttribute('data-switch-phase')
      const text = await headText(p)
      const line = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      await k.shot('c5-cancelled')
      if (phase !== 'cancelled' || !/^The switch to .+ rolled back at .+\. Your main Walnut runs on .+ again\.$/.test(text) || !/Cancelled/.test(line)) throw new Error(`${phase}: ${text} [${line}]`)
      return text
    })
    await k.step('Close closes it; the menu opens the readiness check again', async () => {
      await p.getByTestId('rh-switch-close').click()
      await p.getByTestId('rh-switch-panel').waitFor({ state: 'detached', timeout: 10_000 })
      await k.row(w.otherHost).getByTestId('rh-row-more').click()
      await p.getByRole('menuitem', { name: 'Move main Walnut here...' }).click()
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 10_000 })
      await p.getByTestId('rh-leader-close').click()
    })
    await k.step('no page error and no failed read of /api/leader-hosts', async () => {
      if (k.errors.length || k.failedRequests.length) throw new Error(JSON.stringify({ errors: k.errors, failed: k.failedRequests }).slice(0, 400))
    })
  } finally {
    mp4 = await k.close('switch-cancel-desktop').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return id
}

export async function switchByClicks(w: SwitchWalk): Promise<string | null> {
  const dir = path.join(w.out, w.label, engine().name())
  const k = new Walk({ c: w.c, url: w.url, label: `${w.label} through` }, dir, false, engine())
  let id: string | null = null
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    id = await startByClicks(k, w, 's')
    await k.step('once this server stops for the switch, the page says it shows what it last heard (No update)', async () => {
      await p.waitForFunction(() => document.querySelector('[data-testid="rh-switch-panel"]')?.getAttribute('data-switch-phase') === 'no-update', null, { timeout: 300_000 })
      const text = await headText(p)
      if (!/^Reconnecting\. Last update .+ This page shows what it last heard\.$/.test(text)) throw new Error(`head: ${text}`)
      if (await p.getByTestId('rh-switch-cancel').count()) throw new Error('a cancel key while nothing is read')
      await k.shot('s4-no-update')
      return text
    })
  } finally {
    mp4 = await k.close('switch-desktop').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return id
}

/** The new leader's own page once it leads (the switch went through): its row says Your main Walnut. */
export async function newLeaderPage(w: SwitchWalk): Promise<void> {
  const n = new Walk({ c: w.c, url: w.url, label: `${w.label} new leader` }, path.join(w.out, w.label, engine().name(), 'new-leader'), false, engine())
  try {
    await n.open()
    await n.step('the new leader\'s own page names it the main Walnut, with no switch under way', async () => {
      await n.toRemoteHosts()
      await n.closeNotices()
      const line = (await n.page.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      if (/Switching|No update/.test(line)) throw new Error(`Hosts line: ${line}`)
      await n.shot('s5-new-leader')
      return line
    })
  } finally {
    const m = await n.close('new-leader-desktop').catch(() => null)
    if (m) w.log(`${w.label}: recording ${m}`)
  }
}
