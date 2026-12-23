/**
 * A random walk of the things that used to leave calls in a page's hook queues: at rest after
 * every step the page holds no more of them than it may, and the chat shows what the two switches
 * of Settings say.
 *
 * A state set to the value it already holds starts no render, but React keeps the call in the
 * hook's queue, and the component's next draw in another lane runs once more for it alone
 * (web/src/hooks/useSetOnChange.ts tells the rule). 2026-12-22, read on a page of chats: every
 * message row held two such calls, one for each switch of Settings a row reads ("Show lines Walnut
 * hides", "Always show what Walnut added": web/src/hooks/ui-flag.ts, now a store), and a chat's
 * selection bar took two more at every click anywhere on the page
 * (web/src/components/sessions/QuotePinSelectionBar.tsx).
 *
 * The page: one chat over mocked history (mock-session-harness.ts) whose rows hold what the two
 * switches show or hide: two replies with lines Walnut hides (a fold under each while the first
 * switch is on) and a message of the person's with a status note of Walnut's in front (a row above
 * it while the second is on; its text is the rider fixture's, read from the fixture server). The
 * config read is answered here and its writes go nowhere, so the fixture's shared settings never
 * change under another spec.
 *
 * The walk, by a seeded draw: a switch flipped as another window's change reaches a page (the
 * config's answer changes and the server's `config:changed` is played on the socket); the page
 * left for Org and come back to; a passage of a reply selected with the mouse, which brings the
 * selection pill, then a press elsewhere, which takes it away; a press with nothing selected.
 * After each, with the page at rest (and once more after the last):
 *  - the folds and the note's row are there exactly while their switch is on;
 *  - the hook queues that hold an update React has not rendered, and the updates in them, are no
 *    more than HELD_AT_REST for the engine (held-queues.ts reads them). The updates are held too
 *    because a call made at every press or every config change piles up in one queue: a pile
 *    grows with the walk while the count of queues stands still.
 *
 * What the walk read on its first run, 2026-12-22, with the rows and the selection bar already
 * mended (at most 5 queues and 25 updates in Chromium, 7 and 26 in WebKit), each a call that
 * changes nothing, and all but the last a pile of one more per press or per config change:
 *  - the pin popover set closed at every press in the chat (QuotePinPopover.tsx);
 *  - the output mode pill told the configured default again (OutputModePill.tsx);
 *  - the first-run host answering "nothing to ask" with a function that hands the value back
 *    (FirstRunHost.tsx);
 *  - the task panel's filters told the show priority flag again (useShowPriority.ts);
 *  - the app shell closing a closed drawer at every route change (AppShell.tsx).
 * All five are mended. Three more came by timing, red in WebKit on CI on 2026-12-23, each held
 * until the next draw of its component, and are mended too:
 *  - the task store told an unchanged folder registry again after the socket connects, three calls
 *    when that answer comes after the list's last draw (useTasks.ts);
 *  - the chat panel's title row measured again to the same answer, two calls (useTitleRowTight.ts);
 *  - Home told the default engine and the task defaults again at a config change, read here and
 *    not on CI (launch-source.ts, MainPage.tsx).
 *
 * Ceilings: what the page is read to hold now (nothing, at any step in either engine), lowered with the
 * change that takes a call away, never raised. On the front end as it was before any of this
 * was mended the walk is red at every step: 8 to 22 queues and up to 40 updates in Chromium, 10
 * to 15 queues and up to 56 updates in WebKit.
 *
 * Counted, never timed.
 */
import { expect, test, type Page } from '@playwright/test'
import { idle } from './click-draws-page'
import { heldQueues, watchHeldQueues } from './held-queues'
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForWs } from './mock-session-harness'
import { dragPhrase } from './selection-helpers'
import { beforeAnySend } from './sent-row-time'
import { isolateUiPrefs } from './todo-panel-helpers'

/** The most the page may hold at rest, by engine: hook queues with an update React has not rendered, and the updates in them. */
const HELD_AT_REST: Record<string, { queues: number; updates: number }> = {
  chromium: { queues: 0, updates: 0 },
  webkit: { queues: 0, updates: 0 },
}

const RIDER_SESSION = 'pw-rider-session'
const RIDER_WORDS = 'RIDER_TYPED_STATUS'
const PANEL = `.session-panel[data-session-id="${MOCK_SESSION_ID}"]`
const at = (n: number) => new Date(Date.UTC(2026, 10, 25, 1, 0, n)).toISOString()

/**
 * The rows: two replies with hidden lines, one with none, and (last but one) the person's message
 * with Walnut's note in front. The walk sends nothing: every row was there before (sent-row-time.ts).
 */
const rowsWith = (rider: string): unknown[] => [
  { role: 'user', text: 'WALK_ASK how is it going?', timestamp: beforeAnySend(at(0)) },
  { role: 'assistant', timestamp: at(1), msgId: 'walk-1', text: 'WALK_ANSWER_A the fix is live.', hidden: 'FOR_USER_STATE: answered' },
  { role: 'user', text: 'WALK_ASK2 anything else?', timestamp: beforeAnySend(at(2)) },
  { role: 'assistant', timestamp: at(3), msgId: 'walk-2', text: 'WALK_ANSWER_B all good.\n<walnut-turn status="agent-ack"/>' },
  { role: 'user', text: rider, timestamp: beforeAnySend(at(4)) },
  { role: 'assistant', timestamp: at(5), msgId: 'walk-3', text: 'WALK_ANSWER_C a plain passage to select, with nothing hidden under it.' },
]

/**
 * The page at rest: the main thread quiet, then three frames and a task (a size observer reads a
 * frame after the layout it follows, and what it then sets comes after the thread went quiet),
 * then quiet again.
 */
async function atRest(page: Page): Promise<void> {
  await idle(page)
  await page.evaluate(() => new Promise<void>((done) => {
    let frames = 0
    const frame = () => { if (++frames >= 3) setTimeout(done, 0); else requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
  }))
  await idle(page)
}

/** A draw in [0, 1) from a seed: the same walk every run (mulberry32). */
function draws(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Kind = 'hidden' | 'added' | 'away' | 'select' | 'press'
const WEIGHTS: Array<[number, Kind]> = [[2, 'hidden'], [2, 'added'], [3, 'away'], [2, 'select'], [1, 'press']]

/** The walk of `steps` steps drawn from `seed`, in the engine of the spec that defines it. */
export function defineHeldAtRestWalk({ steps, seed }: { steps: number; seed: number }): void {
  test.setTimeout(600_000)

  test(`a walk of ${steps} steps (the two switches flipped, the page left and come back to, a passage selected): at rest the page holds no more than it may, and the chat shows what the switches say`, async ({ page, browserName }) => {
    const mayHold = HELD_AT_REST[browserName]
    if (!mayHold) throw new Error(`no ceiling of what the page may hold for ${browserName}`)

    // What this page reads as the two switches; the walk flips them here.
    const ui = { show_hidden_lines: true, show_walnut_additions: true }
    await page.route('**/api/config', async (route) => {
      if (route.request().method() !== 'GET') { await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); return }
      const res = await route.fetch()
      const body = await res.json() as { config: { ui?: Record<string, unknown> } }
      body.config.ui = { ...(body.config.ui ?? {}), ...ui }
      await route.fulfill({ response: res, json: body })
    })
    await page.addInitScript(() => {
      try {
        localStorage.setItem('walnut:show-hidden-lines', '1')
        localStorage.setItem('walnut:show-walnut-additions', '1')
        localStorage.setItem('walnut:session-view.default', 'linear')
      } catch { /* none */ }
    })
    await isolateUiPrefs(page)
    await watchHeldQueues(page)

    // The rider fixture's message, as the server holds it: Walnut's status note, then the person's words.
    let rider = ''
    await expect.poll(async () => {
      const res = await page.request.get(`/api/sessions/${RIDER_SESSION}/history`)
      const body = res.ok() ? await res.json() as { messages?: Array<{ role?: string; text?: unknown }> } : {}
      const row = body.messages?.find((m) => m.role === 'user' && typeof m.text === 'string' && m.text.includes(RIDER_WORDS))
      rider = typeof row?.text === 'string' ? row.text : ''
      return rider.length > 0
    }, { timeout: 60_000, message: `the rider fixture's message with ${RIDER_WORDS}, read from the fixture server` }).toBe(true)

    await mockSession(page, rowsWith(rider), 'idle')
    const hist = await open(page)
    await waitForWs(page)
    await expect(hist).toContainText('WALK_ANSWER_C', { timeout: 60_000 })

    const folds = hist.getByTestId('hidden-lines-fold')
    const notes = hist.getByTestId('session-rider-row')
    const pill = page.locator('[data-testid="quote-pin-pill"]')
    const org = page.locator('[data-testid="sidebar-org"]').first()

    /** The rows show what the switches say. */
    const shows = async (when: string) => {
      await expect(folds, `${when}: a fold under each of the two replies with hidden lines, while "Show lines Walnut hides" is ${ui.show_hidden_lines ? 'on' : 'off'}`).toHaveCount(ui.show_hidden_lines ? 2 : 0, { timeout: 30_000 })
      await expect(notes, `${when}: Walnut's note above the person's message, while "Always show what Walnut added" is ${ui.show_walnut_additions ? 'on' : 'off'}`).toHaveCount(ui.show_walnut_additions ? 1 : 0, { timeout: 30_000 })
      await expect(hist, `${when}: the person's words`).toContainText(`${RIDER_WORDS} yes, go for it.`)
    }
    const flip = async (key: keyof typeof ui) => {
      ui[key] = !ui[key]
      await injectEvent(page, 'config:changed', { key: 'ui' })
    }
    const press = async () => {
      const box = await hist.locator('.session-msg-user', { hasText: 'WALK_ASK how is it going' }).first().boundingBox()
      if (!box) throw new Error('the first message is not on screen to press')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    }

    await shows('the chat as it opens')
    // The first visit to Org: its code and data, as for a person who has been there.
    await org.click({ timeout: 20_000 })
    await expect(page.locator('[data-testid="org-page"]')).toBeVisible({ timeout: 30_000 })
    const back = async () => {
      for (let n = 0; n < 4 && !page.url().includes(MOCK_SESSION_ID); n++) await page.goBack()
      await expect(hist).toContainText('WALK_ANSWER_C', { timeout: 30_000 })
      await expect(page.locator(PANEL)).toBeVisible({ timeout: 30_000 })
    }
    await back()

    const next = draws(seed)
    const total = WEIGHTS.reduce((sum, [weight]) => sum + weight, 0)
    const pick = (): Kind => {
      let at = next() * total
      for (const [weight, kind] of WEIGHTS) { if ((at -= weight) < 0) return kind }
      return 'press'
    }
    const holding: string[] = []
    const unread: string[] = []
    const walked: Record<string, number> = {}
    let most = { queues: 0, updates: 0 }
    /** Read what the page holds at rest and hold it to the ceiling. */
    const read = async (when: string, said: Record<string, unknown>) => {
      await atRest(page)
      const held = await heldQueues(page)
      console.log(`HELD-WALK ${browserName} ${JSON.stringify({ ...said, hidden: ui.show_hidden_lines, added: ui.show_walnut_additions, held })}`)
      if (!held) { unread.push(`${when}: no commit was heard to read the page's hook queues from`); return }
      most = { queues: Math.max(most.queues, held.queues), updates: Math.max(most.updates, held.updates) }
      if (held.queues > mayHold.queues || held.updates > mayHold.updates) {
        const places = Object.entries(held.by).sort(([a, x], [b, y]) => y[0] - x[0] || y[1] - x[1] || a.localeCompare(b)).slice(0, 40)
          .map(([place, [queues, updates, sets]]) => `${place} ${queues}${updates > queues ? ` (${updates} updates)` : ''} set to ${sets}`).join('; ')
        holding.push(`${when}: ${held.queues} hook queues hold ${held.updates} updates React has not rendered (at most ${mayHold.queues} and ${mayHold.updates})${held.busy ? ', read while React still had work pending' : ''}; by part and hook place: ${places}`)
      }
    }
    for (let n = 0; n < steps; n++) {
      const kind = pick()
      walked[kind] = (walked[kind] ?? 0) + 1
      if (kind === 'hidden') await flip('show_hidden_lines')
      else if (kind === 'added') await flip('show_walnut_additions')
      else if (kind === 'away') {
        await org.click({ timeout: 20_000 })
        await expect(page.locator('[data-testid="org-page"]')).toBeVisible({ timeout: 30_000 })
        await idle(page)
        await back()
      } else if (kind === 'select') {
        await dragPhrase(page, `${PANEL} .session-history`, 'a plain passage to select')
        await expect(pill, `step ${n}: the selection pill for the passage selected`).toBeVisible({ timeout: 15_000 })
        await idle(page)
        await press()
        await expect(pill, `step ${n}: no selection pill once the press elsewhere took the selection`).toHaveCount(0, { timeout: 15_000 })
      } else await press()

      await shows(`step ${n} (${kind})`)
      await read(`step ${n} (${kind})`, { n, kind })
    }
    // Once more: what an answer or an observer set after the last step's read.
    await read('after the walk', { n: steps, kind: 'end' })
    console.log(`HELD-WALK ${browserName} sum ${JSON.stringify({ steps, seed, walked, most, holding: holding.length, unread: unread.length })}`)

    expect(Object.keys(walked).sort(), 'the walk drew every kind of step').toEqual(['added', 'away', 'hidden', 'press', 'select'])
    expect(unread, 'the page\'s hook queues were read after every step').toEqual([])
    expect(holding, 'at rest after every step, the page holds no more unrendered updates in its hook queues than HELD_AT_REST').toEqual([])
  })
}
