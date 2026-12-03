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
  /**
   * Whether the companion carries the page's read to the leader (remote-takeover.ts companionCarries): then the line is
   * the leader's own while it answers, and B's once it leads; else the companion answers it from the watch's notes
   * throughout (Not reached while A answers, the watch's last word once B leads).
   */
  carries: boolean
}

const lineText = async (k: Walk) => (await k.page.getByTestId('rh-leader-hosts').innerText({ timeout: 5_000 }).catch(() => '')).replace(/\n/g, ' | ')

export async function phoneAwayBrowser(w: PhoneAwayWalk): Promise<string | null> {
  const engine = (process.env.LEADER_HOSTS_BROWSER_ENGINES ?? 'chromium').split(',')[0] === 'webkit' ? webkit : chromium
  const k = new Walk({ c: w.c, url: w.url, label: `${w.label} phone away` }, path.join(w.out, w.label, engine.name()), true, engine, w.token)
  const p = () => k.page
  try {
    await k.open()
    await k.step(`Settings > Remote Hosts opens by taps through the companion while A answers: ${w.carries ? 'A\'s own Hosts line' : 'Not reached, from B\'s watch (this companion carries no read)'}, no key`, async () => {
      await k.toRemoteHosts(false)
      await k.closeNotices()
      await p().getByTestId('rh-leader-hosts-state').waitFor({ state: 'visible', timeout: 60_000 })
      await k.shot('01-a-answers')
      const text = await lineText(k)
      if (w.carries ? /Check again|Can't verify/.test(text) : !/^(Not reached|Can't verify the leader)\b/.test(text)) throw new Error(`the line while A answers: ${text}`)
      return text
    })
    await w.faulted
    // The page reads every 15 s; the watch counts A gone for 10 s before it takes over: Check again, tapped every few
    // seconds once it is offered, reads each note as it comes.
    const shots = new Set<string>()
    const seen: string[] = []
    const watchLine = async (until: RegExp, ms: number): Promise<string | null> => {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const text = await lineText(k)
        if (text && seen.at(-1) !== text) seen.push(text)
        const word = /^(Not reached|No leader|Takeover started|Can't verify the leader)/.exec(text)?.[1]
        if (word && !shots.has(word)) { shots.add(word); await k.shot(`02-${word.toLowerCase().replace(/[^a-z]+/g, '-')}`) }
        if (until.test(text)) return text
        const again = p().getByTestId('rh-leader-check-again')
        if (await again.isVisible().catch(() => false)) await again.tap().catch(() => {})
        await p().waitForTimeout(3_000)
      }
      return null
    }
    await k.step('with A killed, the line says what B\'s standby watch read: No leader (A\'s permission ran out), then Takeover started', async () => {
      const got = await watchLine(/^(No leader|Takeover started)/, 300_000)
      if (!got) throw new Error(`no No leader or Takeover started in 300 s; seen: ${seen.join(' / ')}`)
      if (!/^Takeover started/.test(got)) await watchLine(/^Takeover started/, 120_000)
      return seen.join(' / ')
    })
    await k.step('read only: no row key and no Add host while the leader is away', async () => {
      const keys = await p().getByTestId('rh-row-more').count()
      const add = await p().getByRole('button', { name: /^Add host/ }).count()
      // No word points at a key that is not there (the empty list's hint names Add host only where it is drawn).
      const hint = await p().getByText(/Add host, at the top of the page/).count()
      if (keys || add || hint) throw new Error(`${keys} row menu key(s), ${add} Add host, ${hint} hint naming Add host`)
      return 'none'
    })
    await k.step('"Check again" reads again and says whether a newer reading came (and No leader was seen on the way)', async () => {
      if (!shots.has('No leader')) w.log(`${w.label}: the phone's page never caught No leader between its reads (the watch counts 10 s): ${seen.join(' / ')}`)
      const again = p().getByTestId('rh-leader-check-again')
      if (!(await again.isVisible().catch(() => false))) return `no key now (the line moved on): ${await lineText(k)}`
      await again.tap()
      await p().waitForFunction(() => !document.querySelector('[data-testid="rh-leader-check-again"]')?.textContent?.includes('Checking'), null, { timeout: 30_000 })
      await k.shot('03-checked-again')
      return await lineText(k)
    })
    await k.step(`once B takes over, the line ${w.carries ? 'moves on to B\'s own page through the companion' : 'keeps the watch\'s last word (Takeover started), never No leader again'}`, async () => {
      const first = await lineText(k)
      await Promise.race([w.bLeads, new Promise((r) => setTimeout(r, 300_000))])
      if (w.carries) {
        await p().waitForFunction(() => !/^(Not reached|No leader|Takeover started|Can't verify the leader)/.test(document.querySelector('[data-testid="rh-leader-hosts"]')?.textContent ?? ''), null, { timeout: 120_000, polling: 1_000 }).catch(() => {})
      } else {
        // The watch ended with B's lead; its last note stays the companion's answer until it is stale (13 min).
        await p().waitForTimeout(20_000)
        const again = p().getByTestId('rh-leader-check-again')
        if (await again.isVisible().catch(() => false)) await again.tap().catch(() => {})
        await p().waitForTimeout(3_000)
      }
      await k.shot('04-after')
      const last = await lineText(k)
      if (w.carries ? /^(Not reached|No leader|Takeover started|Can't verify the leader)/.test(last) : !/^Takeover started\b/.test(last)) throw new Error(`${first} -> ${last}`)
      return `${first} -> ${last}`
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
