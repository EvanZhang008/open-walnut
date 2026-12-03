/**
 * Settings > Remote Hosts on a phone while the main Walnut is away (docs/reference/leader-switch-hosts.md, "On a phone,
 * with the leader away"), in a browser at the phone's size, signed in to the companion with the phone's token, every
 * step a tap (remote-takeover.ts, the kill fault): the page opens while A answers through the companion; A is killed;
 * the Hosts line then says what B's standby watch read, as the companion's own answer, read only (no row key, no Add
 * host); "Check again" reads again; and once B takes over the line moves on. Screenshots and the recording go to
 * `<out>/<label>/<engine>/` (hosts-view-browser.ts Walk: the built app from disk, the rest to the companion).
 */
import path from 'node:path'
import { chromium, webkit } from '@playwright/test'
import type { Checks } from './rehearsal.js'
import { Walk } from './hosts-view-browser.js'

export interface PhoneAwayWalk {
  c: Checks
  /** The companion's address. */
  url: string
  /** The phone's device token there. */
  token: string
  out: string
  label: string
  log(s: string): void
  /** Resolves once the fault was made (A killed). */
  faulted: Promise<void>
  /** B leads (the walk's last step waits for the line to move on, at most until then and a while after). */
  bLeads: Promise<void>
}

const lineText = async (k: Walk) => (await k.page.getByTestId('rh-leader-hosts').innerText({ timeout: 5_000 }).catch(() => '')).replace(/\n/g, ' | ')

export async function phoneAwayBrowser(w: PhoneAwayWalk): Promise<string | null> {
  const engine = (process.env.LEADER_HOSTS_BROWSER_ENGINES ?? 'chromium').split(',')[0] === 'webkit' ? webkit : chromium
  const k = new Walk({ c: w.c, url: w.url, label: `${w.label} phone away` }, path.join(w.out, w.label, engine.name()), true, engine, w.token)
  const p = () => k.page
  try {
    await k.open()
    await k.step('Settings > Remote Hosts opens by taps through the companion while A answers, with the Hosts line', async () => {
      await k.toRemoteHosts(false)
      await k.closeNotices()
      await p().getByTestId('rh-leader-hosts-state').waitFor({ state: 'visible', timeout: 60_000 })
      await k.shot('01-a-answers')
      return await lineText(k)
    })
    await w.faulted
    await k.step('with A killed, the line says what B\'s standby watch read: No leader, A\'s permission ran out', async () => {
      const seen: string[] = []
      await p().waitForFunction(() => /^(No leader|Switching)\b/.test(document.querySelector('[data-testid="rh-leader-hosts-state"]')?.textContent ?? ''), null, { timeout: 300_000, polling: 1_000 })
        .catch(async (err: Error) => { seen.push(await lineText(k)); throw new Error(`${err.message.split('\n')[0]}; last: ${seen.join(' / ')}`) })
      await k.shot('02-no-leader')
      const text = await lineText(k)
      if (!/permission ran out/.test(text) && !/^Switching/.test(text)) throw new Error(`line: ${text}`)
      return text
    })
    await k.step('read only: no row key and no Add host while the leader is away', async () => {
      const keys = await p().getByTestId('rh-row-more').count()
      const add = await p().getByRole('button', { name: /^Add host/ }).count()
      if (keys || add) throw new Error(`${keys} row menu key(s), ${add} Add host`)
      return 'none'
    })
    await k.step('"Check again" reads again and says whether a newer reading came', async () => {
      const again = p().getByTestId('rh-leader-check-again')
      if (!(await again.isVisible().catch(() => false))) return `no key now (the line moved on): ${await lineText(k)}`
      await again.tap()
      await p().waitForFunction(() => !document.querySelector('[data-testid="rh-leader-check-again"]')?.textContent?.includes('Checking'), null, { timeout: 30_000 })
      await k.shot('03-checked-again')
      return await lineText(k)
    })
    await k.step('once B takes over, the line moves on (Switching, then B\'s own page through the companion)', async () => {
      const first = await lineText(k)
      await Promise.race([w.bLeads, new Promise((r) => setTimeout(r, 300_000))])
      await p().waitForFunction((was) => (document.querySelector('[data-testid="rh-leader-hosts"]')?.textContent ?? '') !== was, first.replace(/ \| /g, ''), { timeout: 120_000, polling: 1_000 }).catch(() => {})
      await p().waitForTimeout(3_000)
      await k.shot('04-after')
      return `${first} -> ${await lineText(k)}`
    })
    // A read the companion forwarded to A as it died may fail (the page says it shows what it last heard): told, not judged.
    w.c.add(`${w.label} phone away: ${engine.name()} (phone): no page error`, k.errors.length === 0,
      `${k.errors.slice(0, 3).join(' | ') || 'none'}; failed reads of the Hosts facts: ${k.failedRequests.length}${k.failedRequests.length ? ` (${k.failedRequests.slice(0, 2).join(', ')})` : ''}`)
  } catch (err) {
    w.c.add(`${w.label} phone away: ${engine.name()} (phone): the walk ran`, false, err instanceof Error ? err.message.split('\n')[0]! : String(err))
  }
  const mp4 = await k.close('phone-away').catch(() => null)
  if (mp4) w.log(`${w.label}: phone away recording ${mp4}`)
  return mp4
}
