/**
 * The setup from nothing (setup-rehearsal.ts) by clicks, in a person's browser on A, at the Mac app's window size
 * (1512 x 920): Remote Hosts says "Not set up"; B's Details offer "Standby copy of your Walnut" with Set up...; the
 * panel opens with three witnesses picked, a picker lists every place with why one is unavailable; the check's rows
 * turn Ready; Save setup; Undo setup (the form back, Not set up) and Save setup again; Restart Walnut (A ends and starts
 * again, as under its supervisor); the witnesses step turns
 * Done; the first copy turns Done; "Standby ready"; More settings > Main Walnut lists the three witnesses, and its
 * takeover switch is off and unavailable with the reason. Then a phone (390 x 844, a caller off this machine) reads the page
 * with no setup offered. Each engine LEADER_HOSTS_BROWSER_ENGINES names walks it; recordings go to
 * `<out>/<label>/<engine>/` (hosts-view-browser.ts serves the built app from disk).
 */
import path from 'node:path'
import { chromium, webkit, type BrowserType, type Page } from '@playwright/test'
import { Walk } from './hosts-view-browser.js'
import type { SetupWalkKit } from './setup-rehearsal.js'

const stepWord = (n: number) => `[data-testid="rh-setup-step-${n}"]`

/** The Details' "This host" part opened by its own toggle (it starts folded; the page may remember it open). */
async function openThisHost(p: Page): Promise<void> {
  const part = p.getByTestId('rh-details-part-this-host')
  await part.waitFor({ state: 'visible', timeout: 15_000 })
  if (await part.getAttribute('aria-expanded') !== 'true') await part.click()
}

/** Remote Hosts > More settings opened (it may be open already), and its Main Walnut group once the witnesses were read. */
async function openMainWalnut(p: Page) {
  const toggle = p.getByTestId('remote-hosts-more-toggle')
  await toggle.scrollIntoViewIfNeeded()
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const main = p.getByTestId('rh-main-walnut')
  await main.waitFor({ state: 'visible', timeout: 15_000 })
  await p.waitForFunction(() => /^(3 of 3 answer: on |\d of 3 confirm )/.test(document.querySelector('[data-testid="rh-main-witnesses-line"]')?.textContent ?? ''), null, { timeout: 60_000 })
  return main
}

/** Scrolled to the Main Walnut group and waited until it is on screen (WebKit lands a scroll a frame later). */
async function showMainWalnut(p: Page): Promise<void> {
  await p.getByTestId('rh-main-walnut').scrollIntoViewIfNeeded()
  await p.waitForFunction(() => {
    const r = document.querySelector('[data-testid="rh-main-walnut"]')?.getBoundingClientRect()
    return !!r && r.top >= 0 && r.top < window.innerHeight * 0.6
  }, null, { timeout: 5_000 }).catch(() => {})
}

/** The takeover's switch: off, disabled (a click changes nothing), and its line says why. */
async function takeoverOff(p: Page): Promise<string> {
  const sw = p.getByTestId('rh-main-takeover-switch')
  if (!await sw.isDisabled()) throw new Error('the takeover switch is enabled')
  await sw.click({ force: true, timeout: 2_000 }).catch(() => {})
  if (await sw.getAttribute('aria-checked') !== 'false') throw new Error(`the takeover switch reads ${await sw.getAttribute('aria-checked')}`)
  const word = await p.getByTestId('rh-main-takeover-word').innerText()
  const help = await p.getByTestId('rh-main-takeover-help').innerText()
  if (word.trim() !== 'Not available' || !/^Off\. Not available: .+ would take over for good, because the main Walnut could not move back to .+ yet\.$/.test(help.trim())) throw new Error(`takeover: ${word} | ${help}`)
  return `${word}: ${help}`
}

async function desktop(w: SetupWalkKit, dir: string, engine: BrowserType): Promise<string | null> {
  const k = new Walk(w, dir, false, engine)
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    await k.step('Settings > Remote Hosts says the main Walnut has no standby copy yet', async () => {
      await k.toRemoteHosts()
      await k.closeNotices()
      const line = p.getByTestId('rh-leader-hosts-state')
      await line.waitFor({ state: 'visible', timeout: 30_000 })
      const text = (await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')
      if (!/Not set up/.test(text)) throw new Error(`hosts line: ${text}`)
      await k.shot('01-not-set-up')
      return text
    })
    await k.step('B\'s Details offer "Standby copy of your Walnut" with Set up...', async () => {
      await k.row(w.host).getByTestId('rh-row-more').click()
      await p.getByRole('menuitem', { name: 'Details' }).click()
      await p.getByTestId('rh-details').waitFor({ state: 'visible', timeout: 15_000 })
      await openThisHost(p)
      const entry = p.getByTestId(`rh-standby-entry-${w.host}`)
      await entry.waitFor({ state: 'visible', timeout: 30_000 })
      await entry.scrollIntoViewIfNeeded()
      await p.getByTestId(`rh-standby-setup-${w.host}`).waitFor({ state: 'visible', timeout: 30_000 })
      await k.shot('02-details-entry')
      return (await entry.innerText()).replace(/\n/g, ' | ')
    })
    await k.step('Set up... opens the setup under the row with three witnesses picked', async () => {
      await p.getByTestId(`rh-standby-setup-${w.host}`).click()
      const panel = p.getByTestId('rh-setup-panel')
      await panel.waitFor({ state: 'visible', timeout: 15_000 })
      await p.getByTestId('rh-details').waitFor({ state: 'detached', timeout: 10_000 })
      const picked = await Promise.all([1, 2, 3].map((n) => p.getByTestId(`rh-setup-witness-${n}`).innerText()))
      if (picked.some((t) => /Pick a place/.test(t))) throw new Error(`picks: ${picked.join(' | ')}`)
      await k.shot('03-panel')
      return picked.join(' | ')
    })
    await k.step('a witness picker lists every place, the ones picked elsewhere unavailable with why; Escape closes it', async () => {
      await p.getByTestId('rh-setup-witness-3').click()
      const menu = p.getByTestId('rh-setup-witness-menu')
      await menu.waitFor({ state: 'visible', timeout: 10_000 })
      // The places are radio rows (one is checked); a disabled one's why is the menu's reason line under it, once.
      const items = await menu.locator('[role^="menuitem"]').allInnerTexts()
      const whole = await menu.innerText()
      await k.shot('04-picker')
      const once = (re: RegExp) => (whole.match(new RegExp(re.source, 'g')) ?? []).length === 1
      if (items.length < 3 || !once(/already witness 1/) || !once(/already witness 2/)) throw new Error(`menu: ${whole.replace(/\n/g, ' | ')}`)
      await p.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached', timeout: 5_000 })
      return items.map((t) => t.replace(/\n/g, ' ')).join(' | ')
    })
    // Every row Ready: the witnesses read and each holding nothing, and the way back through A's own host row.
    const allReady = async (shot: string) => {
      await p.waitForFunction(() => {
        const rows = [...document.querySelectorAll('[data-testid^="rh-setup-row-"]')]
        return rows.length === 6 && rows.every((r) => r.getAttribute('data-check-state') === 'ready')
      }, null, { timeout: 300_000 })
      await p.getByTestId('rh-setup-save').waitFor({ state: 'visible' })
      if (await p.getByTestId('rh-setup-save').isDisabled()) throw new Error('Save setup is disabled')
      await p.getByTestId('rh-setup-check').scrollIntoViewIfNeeded()
      await k.shot(shot)
      return (await p.getByTestId('rh-setup-check').innerText()).replace(/\n/g, ' | ').slice(0, 700)
    }
    const saveNow = async (shot: string) => {
      await p.getByTestId('rh-setup-save').click()
      await p.locator(stepWord(1)).waitFor({ state: 'visible', timeout: 60_000 })
      await p.getByTestId('rh-setup-action-restart').waitFor({ state: 'visible', timeout: 30_000 })
      const words = await p.locator('[data-testid^="rh-setup-step-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-step-word')))
      if (words[0] !== 'Done') throw new Error(`steps: ${words.join(' ')}`)
      await p.getByTestId('rh-setup-steps').scrollIntoViewIfNeeded()
      await k.shot(shot)
      return `${words.join(' ')}; ${(await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')}`
    }
    await k.step('the check\'s rows turn Ready (each witness holding nothing, a way back) and Save setup is offered', () => allReady('05-ready'))
    await k.step('Save setup: settings saved, Restart Walnut and Undo setup offered, the witnesses next', async () => {
      const said = await saveNow('06-saved')
      await p.getByTestId('rh-setup-action-undo').waitFor({ state: 'visible', timeout: 10_000 })
      return said
    })
    await k.step('Undo setup: the settings go, the form comes back and the page says Not set up', async () => {
      await p.getByTestId('rh-setup-undo').scrollIntoViewIfNeeded()
      await p.getByTestId('rh-setup-action-undo').click()
      await p.getByTestId('rh-setup-save').waitFor({ state: 'visible', timeout: 60_000 })
      await p.waitForFunction(() => /Not set up/.test(document.querySelector('[data-testid="rh-leader-hosts"]')?.textContent ?? ''), null, { timeout: 30_000 })
      await k.shot('06a-undone')
      // What the page knows of each place just after the undo (a host's service may restart on the config change).
      const places = await p.evaluate(async () => ((await (await fetch('/api/leader-hosts')).json())?.setup?.places ?? []).map((x: { key: string; why: string | null; beforeLead: boolean }) => `${x.key}:${x.beforeLead ? 'before-lead' : 'after-lead'}:${x.why ?? 'ok'}`).join(', '))
      return `${(await p.getByTestId('rh-leader-hosts').innerText()).replace(/\n/g, ' | ')}; places: ${places}`
    })
    await k.step('the check turns Ready again, and Save setup saves again', async () => `${await allReady('06b-ready-again')} => ${await saveNow('06c-saved-again')}`)
    await k.step('Restart Walnut: A ends and starts again, and the restart step turns Done', async () => {
      await p.getByTestId('rh-setup-action-restart').click()
      await p.getByText('Restarting...').first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
      await k.shot('07-restarting')
      if (!await w.restarted()) throw new Error('A did not start again')
      await p.waitForFunction((sel) => document.querySelector(sel)?.getAttribute('data-step-word') === 'Done', stepWord(2), { timeout: 180_000 })
      await k.shot('08-restarted')
      return (await p.locator(stepWord(2)).innerText()).replace(/\n/g, ' | ')
    })
    await k.step('the witnesses step turns Done (all three set up and read back), the first copy Done, and Standby ready shows', async () => {
      await p.waitForFunction((sel) => document.querySelector(sel)?.getAttribute('data-step-word') === 'Done', stepWord(3), { timeout: 480_000 })
      await p.getByTestId('rh-setup-ready').waitFor({ state: 'visible', timeout: 300_000 })
      // Once a witness is set up, an undo would leave it behind: the window no longer offers one.
      if (await p.getByTestId('rh-setup-undo').count()) throw new Error('Undo setup is still offered with the witnesses set up')
      await p.getByTestId('rh-setup-next').scrollIntoViewIfNeeded()
      await k.shot('09-standby-ready')
      return `${(await p.locator(stepWord(3)).innerText()).replace(/\n/g, ' | ')}; ${(await p.getByTestId('rh-setup-first-copy').innerText()).replace(/\n/g, ' | ')}`
    })
    await k.step('Check readiness opens the readiness check of B under its row', async () => {
      await p.getByTestId('rh-setup-action-check-readiness').click()
      await p.getByTestId('rh-leader-panel').waitFor({ state: 'visible', timeout: 15_000 })
      await p.waitForFunction(() => /^Checked /.test(document.querySelector('[data-testid="rh-leader-head"]')?.textContent ?? ''), null, { timeout: 600_000 })
      await k.shot('10-readiness')
      const head = (await p.getByTestId('rh-leader-head').innerText()).trim()
      const rows = await p.locator('[data-testid^="rh-leader-row-"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')!.slice('rh-leader-row-'.length)}=${e.getAttribute('data-check-state')}: ${(e.textContent ?? '').replace(/\s+/g, ' ').slice(0, 700)}`))
      await p.getByTestId('rh-leader-close').click()
      return `${head} [${rows.join(' | ')}]`
    })
    await k.step('B\'s row now says Standby copy; its Details say the copy is kept there, with Show setup', async () => {
      await k.row(w.host).getByText('Standby copy', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
      await k.row(w.host).getByTestId('rh-row-more').click()
      await p.getByRole('menuitem', { name: 'Details' }).click()
      await openThisHost(p)
      const entry = p.getByTestId(`rh-standby-entry-${w.host}`)
      await entry.waitFor({ state: 'visible', timeout: 30_000 })
      await entry.scrollIntoViewIfNeeded()
      const text = await entry.innerText()
      if (!/Kept here/.test(text) || !/Show setup/.test(text)) throw new Error(`entry: ${text}`)
      await k.shot('11-kept-here')
      await p.getByTestId('rh-details-hide').click()
      return text.replace(/\n/g, ' | ')
    })
    await k.step('More settings > Main Walnut: the witnesses as A reads them, each one in the details, and the takeover off and unavailable with its reason', async () => {
      await openMainWalnut(p)
      await showMainWalnut(p)
      await k.shot('14-main-walnut')
      await p.getByTestId('rh-main-witness-details-toggle').click()
      const rows = p.locator('[data-testid="rh-main-witness-details"] [data-witness-state]')
      await rows.first().waitFor({ state: 'visible', timeout: 10_000 })
      const states = await rows.evaluateAll((els) => els.map((e) => `${(e.querySelector('.settings-row-label')?.textContent ?? '').trim()}=${e.getAttribute('data-witness-state')}`))
      if (states.length !== 3 || states.some((x) => /=Not read$/.test(x))) throw new Error(`details: ${states.join(' | ')}`)
      await showMainWalnut(p)
      await k.shot('15-witness-details')
      const help = await takeoverOff(p)
      await p.getByTestId('rh-main-witness-details-toggle').click()
      return `${await p.getByTestId('rh-main-witnesses-line').innerText()} | ${states.join(' | ')} | ${help}`
    })
    await k.step('no page error and no failed read of /api/leader-hosts', async () => {
      if (k.errors.length || k.failedRequests.length) throw new Error(JSON.stringify({ errors: k.errors, failed: k.failedRequests }).slice(0, 400))
    })
  } finally {
    mp4 = await k.close('setup-desktop').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return mp4
}

async function phone(w: SetupWalkKit, dir: string, engine: BrowserType): Promise<string | null> {
  const k = new Walk(w, dir, true, engine)
  let mp4: string | null = null
  try {
    await k.open()
    const p = k.page
    await k.step('a phone reads the set-up page and its row menu offers no setup and no move', async () => {
      await k.toRemoteHosts()
      await k.closeNotices()
      await k.row(w.host).getByText('Standby copy', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
      await k.row(w.host).scrollIntoViewIfNeeded()
      await k.shot('12-phone')
      await k.row(w.host).getByTestId('rh-row-more').tap()
      await p.getByRole('menu').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
      const items = await p.locator('[role^="menuitem"]').allInnerTexts()
      await k.shot('13-phone-menu')
      if (items.some((t) => /Keep a standby copy here|Move main Walnut here/.test(t))) throw new Error(`items: ${items.join(' | ')}`)
      await p.keyboard.press('Escape')
      return items.join(' | ')
    })
    await k.step('the phone reads More settings > Main Walnut too, the takeover off and unavailable', async () => {
      await openMainWalnut(p)
      await showMainWalnut(p)
      // The switch's own check scrolls it into view, which WebKit at a phone's size does by its click only.
      const off = await takeoverOff(p)
      await k.shot('16-phone-main-walnut')
      return `${await p.getByTestId('rh-main-witnesses-line').innerText()} | ${off}`
    })
  } finally {
    mp4 = await k.close('setup-phone').catch(() => null)
    if (mp4) w.log(`${w.label}: recording ${mp4}`)
  }
  return mp4
}

export async function setupBrowser(w: SetupWalkKit): Promise<string[]> {
  const names = (process.env.LEADER_HOSTS_BROWSER_ENGINES || 'chromium').split(',').map((x) => x.trim())
  const out: string[] = []
  // The setup runs once: the first engine walks it; every engine then walks the phone's read of the result.
  for (const [i, name] of names.entries()) {
    const engine = name === 'webkit' ? webkit : chromium
    const dir = path.join(w.out, w.label, engine.name())
    if (i === 0) { const mp4 = await desktop(w, dir, engine); if (mp4) out.push(mp4) }
    const mp4 = await phone(w, dir, engine)
    if (mp4) out.push(mp4)
  }
  return out
}
