/**
 * He changes his pick on a decision (core/org/thread-repick.ts): that reads no more than his first pick did. Answers of its Request
 * that were never on his screen (had-on-screen.ts) keep their Acknowledge, on the page as on the server, at 1568 and 390 px, on today's
 * card and the lighter one, in the Threads list. Six answers stand over the question and he only comes to the options; what they show is
 * the same after his first pick and after the other one. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.PICK_CHANGED_OUT ?? 'test-results/thread-pick-changed-unseen'
const TODAY = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear'])]
const LOOKS = { today: TODAY, lighter: [...TODAY, 'threads_light_card'] } as const, WIDTHS = [1568, 390] as const
const TREES = ['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elder', 'Fir'], first = (tree: string) => `${tree} was looked at.`
const idOf = (k: number) => `th-0f7${k}00000000`
let look: Look | undefined
const undo: RestoreServerFlags[] = []
test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Changed pick', STAMP, ({ thread }) => [1, 2, 3, 4].map((k) => {
    const filed = (n: number, min: number, more: object) => ({ id: `rp-0f7${k}00000${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), placed: true, ...more })
    const answers = TREES.map((tree, i) => filed(i + 1, 30 - i, { kind: 'answer', from: 'answer', text: [first(tree), ...Array.from({ length: 5 }, (_, p) => `${tree}, note ${p + 1}: it was looked at on Monday and again on Thursday after the rain, and what was found is written here in one plain sentence.`)].join('\n\n') }))
    const ask = `Larch or oak for bed ${k}?`, options = ['Larch', 'Oak'].map((label, i) => ({ id: `o-${i}`, label }))
    const question = filed(9, 5, { kind: 'ask', from: 'ask', text: 'Larch is cheaper; oak lasts longer.', ask, askId: `ask-${k}`, options: ['Larch', 'Oak'], choices: options })
    const his = { id: `tm-0f7${k}000001`, at: ago(40), text: `How is bed ${k}?`, asks: `Bed ${k}`, via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [...answers, question] }
    return { ...(thread(idOf(k), `Garden bed ${k}`, [his], 2) as object), state: 'needs', ask, askId: `ask-${k}`, needsAt: ago(5), options }
  }) as never)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  undo.push(await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true }))
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { for (const f of undo.reverse()) await f(request); await cleanLook(request, look) })

let k = 0
for (const l of Object.keys(LOOKS) as Array<keyof typeof LOOKS>) for (const w of WIDTHS) {
  const id = idOf(k += 1)
  test(`${l}, ${w}: another option as his pick leaves the answers that were never on his screen to be read`, async ({ page }) => {
    await preparePage(page, w < 500 ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1000, theme: 'light' }, [...LOOKS[l]])
    await openLead(page, look!.project, T.beds[38]!)
    if (w < 500) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first()
    const option = (label: string) => card.getByTestId('org-answer-option').filter({ hasText: label, visible: true }).last()
    const shot = (name: string) => page.screenshot({ path: `${OUT}/${l}-${w}-${name}.png` })
    /** The answers the card draws as his to read, and those the server has unread. */
    const drawn = () => card.evaluate((el, lines) => lines.filter((line) => [...el.querySelectorAll('p')].find((p) => p.textContent === line)?.closest('[data-said-at]')?.hasAttribute('data-needs-him')), TREES.map(first))
    const unread = async () => ((await threadsOf(page.request, look!.lead)).find((t) => t.id === id) as unknown as { messages: Array<{ replies?: Array<{ kind: string; text: string; acted?: unknown }> }> }).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind !== 'ask' && !r.acted).map((r) => r.text.split('\n')[0]!)
    await expect(option('Larch')).toBeVisible({ timeout: 30_000 })
    await option('Larch').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 30)

    await option('Larch').click()
    await expect(option('Larch')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await unread()).length, { message: 'answers never on his screen, on the server' }).toBeGreaterThan(0)
    const left = await unread()
    await expect.poll(drawn).toEqual(left)
    await shot('1-picked')

    await expect(option('Oak')).toBeEnabled()
    await option('Oak').click()
    await expect(option('Oak')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await threadsOf(page.request, look!.lead)).find((t) => t.id === id)!.messages.map((m) => m.text)).toContain('Oak')
    await framesDrawn(page, 60)
    await shot('2-changed')
    expect(await unread(), 'the server').toEqual(left)
    expect(await drawn(), 'and the page').toEqual(left)
  })
}
