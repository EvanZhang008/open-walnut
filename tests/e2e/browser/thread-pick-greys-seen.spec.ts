/**
 * His pick on a card of the chat reads what he had on his screen of its Request, and no more (had-on-screen.ts, core/org/request-replied.ts),
 * at 1568 and 390 px, on today's card and the lighter one. Three cards of one thread: an answer far up, never on his screen; an answer
 * right over the question; the question, with words over its options. He picks an option:
 *  1. At once the question's card and the answer over it are grey, and the one far up keeps its Acknowledge: grey or with a key, never neither.
 *     The question's card says its own word at its head, never that the one far up needs him, and nothing moves at his press, nor as an error bar comes
 *     over the chat and leaves.
 *  2. The send names that one as not on his screen, so the server leaves it unread too (tests/web/not-on-screen.test.ts has its half).
 * And words of another Request over the options he picks keep their Acknowledge on that card. Invented garden data; the chat's rows are
 * mocked over a real lead task's threads.
 */
import { expect, test, type Locator } from '@playwright/test'
import { MOCK_SESSION_ID, mockSession, open, waitForWs } from './mock-session-harness'
import { discoverBrowserFixture } from './codex-test-audit'
import { LIGHT_RUN } from './light-run'
import { pinPageFlags } from './page-flags'
import { pickCards } from './chat-cards-mode-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { beforeAnySend } from './sent-row-time'
import { answerTaskList } from './task-list-stub'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'
import { cardOpenLine } from '../../../src/lib/card-tag'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Pick reads seen ${STAMP}`
const OUT = process.env.PICK_READS_OUT ?? 'test-results/thread-pick-greys-seen'
const TODAY = [...new Set([...TIME_FLAGS, 'threads_chat_cards', 'reply_thread_line', 'threads_ref_cards', 'threads_request_response', 'threads_conversation_status', 'threads_ack_clear'])]
const LOOKS = { today: TODAY, lighter: [...TODAY, 'threads_light_card'] } as const
const A = 'th-0fe100000000', B = 'th-0fe200000000'
const FAR = 'PK_FAR The far bed was dug over and the stones are out.', NEAR = 'PK_NEAR The near bed is raked and ready for the stakes.', WHY = 'PK_WHY Larch is cheaper; oak lasts longer.', OTHER = 'PK_OTHER The hose is mended and hangs by the door.'
const ASK = { [A]: 'PK_A Larch or oak for the stakes?', [B]: 'PK_B Larch or oak for the gate?' } as Record<string, string>
const LABELS = ['Larch', 'Oak'], OPTIONS = LABELS.map((label, i) => ({ id: `o-${i}`, label }))
const now = Date.now(), at = (min: number) => new Date(now - min * 60_000).toISOString()
const rp = (n: number) => `rp-0fe0000000${n}`
const made: string[] = [], lead = { task: '' }
let release: RestoreServerFlags | null = null

const ends = (id: string, asks: boolean) => `<walnut-card thread="${id}" ${asks ? `state="needs" ask="${ASK[id]}" options="${LABELS.join('; ')}"` : 'state="answered"'} latest="Filed"/>`
/** One reply of the agent as the chat holds it, a card of `id`, filed as the replies `are`. */
const row = (n: number, id: string, words: string, min: number, are: number[], asks = false) => ({ wrote: [{ id, replies: are.map(rp) }], role: 'assistant', msgId: `pk-${n}`, timestamp: at(min), text: words, hidden: `${cardOpenLine(id)}\n${ends(id, asks)}`, raw: [cardOpenLine(id), words, ends(id, asks)].join('\n') })
const between = Array.from({ length: 8 }, (_, i) => [
  { role: 'user', msgId: `pk-u${i}`, timestamp: beforeAnySend(at(80 - i * 2)), text: `PK_ASK ${i}: how are the roses?` },
  { role: 'assistant', msgId: `pk-a${i}`, timestamp: at(79 - i * 2), text: `The roses are fine. ${'The bed was weeded and watered again. '.repeat(14)}` },
]).flat()
const ROWS = {
  [A]: [{ role: 'user', msgId: 'pk-0', timestamp: at(100), text: 'PK_START how do the beds stand?' }, row(1, A, FAR, 95, [1]), ...between, row(2, A, NEAR, 30, [2]), row(3, A, WHY, 20, [3], true)],
  [B]: [{ role: 'user', msgId: 'pk-0', timestamp: at(100), text: 'PK_START how does the gate stand?' }, row(4, B, OTHER, 20, [4, 5], true)],
} as Record<string, Array<Record<string, unknown>>>

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true, threads_layers: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const said = (n: number, name: string, text: string, min: number, more: object = {}) => ({ id: rp(n), name, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
  const asks = (n: number, name: string, id: string, text: string) => said(n, name, text, 20, { kind: 'ask', from: 'ask', ask: ASK[id], askId: `ask-${id}`, options: LABELS, choices: OPTIONS })
  const his = (n: number, req: number, min: number, replies: object[]) => ({ id: `tm-0fe00000000${n}`, at: at(min), text: `PK_HIS ${n}: how does it stand?`, asks: `Garden bed ${n}`, via: 'chat', readsNothing: true, req, round: 'A', replies })
  const thread = (id: string, title: string, messages: object[]) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'needs', ask: ASK[id], askId: `ask-${id}`, needsAt: at(20), options: OPTIONS, createdAt: at(110), updatedAt: at(20), messages, nextN: 9 })
  writeLeadThreads(walnutHome, lead.task, [
    thread(A, 'Stakes', [his(1, 1, 100, [said(1, 'A1', FAR, 95), said(2, 'A2', NEAR, 30), asks(3, 'A3', A, WHY)])]),
    thread(B, 'Gate', [his(2, 1, 100, [said(4, 'A1', OTHER, 20)]), his(3, 2, 90, [asks(5, 'A1', B, ASK[B]!)])]),
  ] as never)
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); if (release) await release(request) })

/** What a card shows him: grey, or an Acknowledge in sight. */
const stands = (card: Locator) => card.evaluate((el) => {
  const key = [...el.querySelectorAll<HTMLElement>('button')].some((b) => /^Acknowledge$/.test((b.textContent ?? '').trim()) && b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden')
  return el.hasAttribute('data-ack-stay-box') ? (key ? 'grey, with a key' : 'grey') : key ? 'key' : 'neither'
})

for (const look of Object.keys(LOOKS) as Array<keyof typeof LOOKS>) for (const width of [1568, 390]) for (const id of [A, B]) {
  test(`${look}, ${width}: ${id === A ? 'the answer over the question greys with his pick, one never on his screen keeps its key' : 'words of another Request over the options keep their key'}`, async ({ page, request }) => {
    const rows = ROWS[id]!, name = `${look}-${width}-${id === A ? 'same' : 'other'}`
    await page.setViewportSize({ width: 1568, height: 1000 })
    await pinPageFlags(page, [...LOOKS[look]])
    await mockSession(page, rows, 'idle', undefined, { taskId: lead.task, project: PROJECT })
    await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
      if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
      await route.fulfill({ json: { messages: rows.map(({ raw, ...r }) => ({ ...r, ...(raw ? { rawText: raw } : {}) })), cursor: rows.length, delta: false } })
    })
    const tasks = ((await (await request.get('/api/tasks')).json()) as { tasks: Array<{ id: string }> }).tasks
    await answerTaskList(page, () => tasks.map((t) => (t.id === lead.task ? { ...t, session_id: MOCK_SESSION_ID, session_ids: [MOCK_SESSION_ID] } : t)))
    const hist = await open(page)
    await waitForWs(page)
    await pickCards(page, page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
    if (width < 500) await page.setViewportSize({ width, height: 844 })
    const card = (words: string) => hist.locator('[data-testid="chat-thread-card"]').filter({ hasText: words })
    const asked = hist.locator('[data-testid="chat-thread-card"]').filter({ has: page.getByTestId('org-answer-option') }).last()
    const option = asked.getByTestId('org-answer-option').filter({ hasText: 'Larch', visible: true })
    await expect(option).toBeVisible({ timeout: 60_000 })
    await option.scrollIntoViewIfNeeded()
    await framesDrawn(page, 12)
    if (id === A) { await expect(card(NEAR)).toBeInViewport(); await expect(card(FAR)).not.toBeInViewport() }
    await page.screenshot({ path: `${OUT}/${name}-1-before.png` })
    await page.evaluate(() => {
      const w = window as unknown as { __capturedWs: WebSocket; __sent: string[] }, out = w.__capturedWs.send.bind(w.__capturedWs)
      w.__sent = []
      w.__capturedWs.send = (d) => { w.__sent.push(String(d)); out(d) }
    })
    /** Where its name and its options stand. */
    const places = () => asked.or(card(ASK[A]!)).last().evaluate((el) => [...el.querySelectorAll('[data-testid="chat-thread-card-title"], [data-testid="org-answer-option"]')].flatMap((x) => { const b = x.getBoundingClientRect(); return [b.left, b.top] }))
    const was = await places()
    await option.click()
    await framesDrawn(page, 12)
    await page.screenshot({ path: `${OUT}/${name}-2-picked.png` })
    if (id === A) {
      const are = await places()
      expect(was.filter((x, k) => !(Math.abs(x - are[k]!) <= 1)), 'its name and its options stand where they stood').toEqual([])
      await expect(asked.or(card(ASK[A]!)).last().getByText('Needs you', { exact: true }).filter({ visible: true }), 'a greyed card says its own status alone').toHaveCount(0)
      await expect.poll(async () => [await stands(card(FAR)), await stands(card(NEAR)), await stands(asked.or(card(ASK[A]!)).last())]).toEqual(['key', 'grey', 'grey'])
      // The answer does not reach this session: an error bar comes over the chat and leaves as his words land at its end. Neither moves the card (reader-anchor.ts clampedByRoom).
      await expect(hist.getByText('Larch', { exact: true }).filter({ visible: true }), 'his words at the end').toHaveCount(2)
      await expect(page.getByRole('button', { name: 'Recheck' })).toHaveCount(0)
      await framesDrawn(page, 12)
      const then = await places()
      expect(was.filter((x, k) => !(Math.abs(x - then[k]!) <= 1)), 'and they stand there once the error bar has left').toEqual([])
    } else {
      await expect.poll(() => stands(card(OTHER))).toBe('key')
      // In the decision's last row, and it takes his press though the decision is grey.
      await expect(card(OTHER).getByTestId('chat-thread-card-ack')).toBeInViewport()
      await card(OTHER).getByTestId('chat-thread-card-ack').click({ trial: true })
      // On the lighter card the field is the row of its own over the key.
      const lighter = look === 'lighter' || LIGHT_RUN
      const [reply, key] = await Promise.all([card(OTHER).locator(lighter ? '.chat-lighter-own .reply-open' : '.org-thread-box-card-key .reply-open').boundingBox(), card(OTHER).getByTestId('chat-thread-card-ack').boundingBox()])
      expect(lighter ? key!.y - (reply!.y + reply!.height) : key!.x - (reply!.x + reply!.width), 'its room beside the Reply').toBeGreaterThanOrEqual(4)
    }
    const sent = (await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent)).map((d) => JSON.parse(d) as { method?: string; payload?: { message?: string; threadDrewTo?: string } }).filter((f) => f.method === 'session:send')
    expect(sent.map((f) => f.payload?.message)).toEqual(['Larch'])
    expect(sent[0]!.payload!.threadDrewTo ?? '').toMatch(id === A ? new RegExp(` -${rp(1)}$`) : /Z$/)
    if (id === A) { await card(FAR).scrollIntoViewIfNeeded(); await framesDrawn(page, 12); await page.screenshot({ path: `${OUT}/${name}-3-far.png` }) }
  })
}
