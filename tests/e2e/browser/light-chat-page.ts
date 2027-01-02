/**
 * A chat of a lead drawn as cards in the lighter look (threads_light_card): its rows are mocked over a real lead task, its
 * threads and what is done to them are the real server's.
 */
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { cardOpenLine } from '../../../src/lib/card-tag'
import { pickCards } from './chat-cards-mode-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { MOCK_SESSION_ID, mockSession, open } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { beforeAnySend } from './sent-row-time'
import { holdServerFlags } from './server-flags'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'

export const LIGHT_CHAT_FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_chat_cards: true, threads_light_card: true }

/** One row of the chat as its history has it, and the reply as its agent wrote it, its card's lines with it. */
export interface ChatRow { row: { role: 'user' | 'assistant'; text: string; timestamp: string; msgId: string; hidden?: string; thread?: { id: string }; mergedUuids?: string[] }; written?: string }
export const his = (msgId: string, timestamp: string, text: string, thread?: string): ChatRow => ({ row: { role: 'user', text, timestamp: beforeAnySend(timestamp), msgId, ...(thread ? { thread: { id: thread } } : {}) } })
export const plain = (msgId: string, timestamp: string, text: string): ChatRow => ({ row: { role: 'assistant', text, timestamp, msgId } })
/** A reply that is one card of `thread`; `end`: what its last line says after the thread's id. */
export function card(msgId: string, timestamp: string, thread: string, text: string, end: string): ChatRow {
  const first = cardOpenLine(thread), last = `<walnut-card thread="${thread}" ${end}/>`
  return { row: { role: 'assistant', text, hidden: `${first}\n${last}`, timestamp, msgId }, written: `${first}\n${text}\n${last}` }
}

export interface Lead { id: string; project: string; stop: (request: APIRequestContext) => Promise<void> }
/** A lead of its own project with `threads`, the switches on for it. */
export async function leadWith(request: APIRequestContext, project: string, threads: Array<Record<string, unknown>>, flags: Record<string, boolean> = LIGHT_CHAT_FLAGS): Promise<Lead> {
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  const release = await holdServerFlags(request, walnutHome, flags), made: string[] = []
  const stop = async (later: APIRequestContext): Promise<void> => { for (const x of [...made].reverse()) await removeTask(later, x).catch(() => {}); await release(later) }
  try {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Home ${project}`, project, source: 'local' })).task.id)
    const id = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(id)
    await firstTurnOver(request, walnutHome, id)
    // The end of its first turn may still be on its way into the same file, and would take these out of it.
    await expect(async () => {
      writeLeadThreads(walnutHome, id, threads)
      await new Promise((done) => setTimeout(done, 300))
      const text = await (await request.get(`/api/v1/tasks/${id}/threads`)).text()
      expect(threads.filter((t) => !text.includes(String(t.id))).map((t) => t.id)).toEqual([])
    }).toPass({ timeout: 30_000 })
    return { id, project, stop }
  } catch (err) { await stop(request); throw err }
}

/** The chat of `lead` with these rows, drawn as cards: `count` of them, or none counted. */
export async function openChat(page: Page, lead: Lead, all: readonly ChatRow[], size: { width: number; height: number }, count: number | null, flags: Record<string, boolean> = LIGHT_CHAT_FLAGS): Promise<{ cards: Locator; pane: Locator; hist: Locator }> {
  const rows = all.map((r) => r.row), written = new Map(all.flatMap((r) => (r.written ? [[r.row.msgId, r.written] as const] : [])))
  await pinPageFlags(page, flags)
  await mockSession(page, rows, 'idle', undefined, { taskId: lead.id, project: lead.project })
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('raw') !== '1') return route.fallback()
    await route.fulfill({ json: { messages: rows.map((r) => ({ ...r, ...(written.has(r.msgId) ? { rawText: written.get(r.msgId) } : {}) })), cursor: rows.length, delta: false } })
  })
  const hist = await open(page), pane = page.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await pickCards(page, pane)
  await page.setViewportSize(size)
  const cards = hist.getByTestId('chat-thread-card')
  if (count === null) await expect(cards.first()).toBeVisible({ timeout: 60_000 })
  else await expect(cards).toHaveCount(count, { timeout: 60_000 })
  return { cards, pane, hist }
}
