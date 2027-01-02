/**
 * A chat whose session said several things on one thread, each drawn as a card of its own (experiment threads_chat_cards): what the
 * specs of his acts on those cards start from (chat-card-reply-reads.spec.ts, chat-card-acts-stay.spec.ts). A real mock session
 * writes every reply. Invented garden data.
 */
import fs from 'node:fs'
import { expect, type Locator, type Page } from '@playwright/test'
import { api, gates as gatesOf, helperWithThreads, sayDirective } from './card-stream-helpers'
import { pickCards } from './chat-cards-mode-helpers'
import { framesDrawn } from './thread-close-motion-helpers'

type Served = { id: string; closed?: unknown; ackUndo?: Array<{ at: string; boxes: string[] }>; messages: Array<{ id: string; text: string; replyTo?: { id: string }; replies?: Array<{ id: string; text: string }> }>; status5: { messages: Record<string, string> } }

/** Chats of a spec run stamped `stamp`; `made` takes each one's task to clean up. */
export function chatsOf(stamp: string, made: string[]) {
  const gates = gatesOf(stamp)
  /** A session whose turns (`oneTurn`: whose one turn) wrote `news`, one answer each, on one thread, its chat drawn as cards. */
  const chatOf = async (page: Page, title: string, news: readonly string[], oneTurn = false) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const { panel, pane, taskId, sessionId } = await helperWithThreads(page, made, `${title} ${stamp}`)
    if (await pane.isVisible()) await panel.getByTestId('session-threads-chip').click()
    await pickCards(page, panel)
    const threads = async () => (await api<{ threads: Served[] }>('GET', `/api/v1/tasks/${taskId}/threads?rows=whole&limit=100`)).threads
    const holding = async (words: string) => (await threads()).find((t) => t.messages.some((m) => m.replies?.some((r) => r.text.includes(words))))
    const part = (id: string, i: number) => [`<walnut-card open="${id}"/>`, news[i]!, `<walnut-card thread="${id}" state="answered"${i ? '' : ' title="Parts for the gate"'} latest="Part news ${i + 1}"/>`]
    const say = async (directive: string, words: readonly string[]) => {
      const field = panel.locator('.session-panel-input textarea:visible').first()
      await field.fill(`${directive} and the parts?`)
      await field.press('Enter')
      for (const w of words) await expect.poll(async () => !!(await holding(w)), { timeout: 90_000, message: `stored: ${w}` }).toBe(true)
    }
    const gate = async (n: number) => { const f = await gates.make(`${title.replace(/\W/g, '')}${n}`); fs.writeFileSync(f, 'open'); return f }
    if (oneTurn) await say(sayDirective(news.flatMap((_, i) => [...(i ? ['[[next]]'] : []), ...part('{thread}', i)]), await gate(0)).replace('stream-partial-say:', 'stream-partial-saymulti:'), news)
    else for (const [i, words] of news.entries()) await say(sayDirective(part(i ? (await holding(news[0]!))!.id : '{thread}', i), await gate(i)), [words])
    const id = (await holding(news[0]!))!.id
    const thread = async () => (await threads()).find((t) => t.id === id)!
    /** The words the server says he has not read. */
    const unread = async () => { const t = await thread(); return t.messages.flatMap((m) => m.replies ?? []).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text).sort() }
    /** One more reply of the session, `lines` with the thread's id for `{it}`, sent as one turn. */
    const tell = async (lines: readonly string[], n: number) => say(sayDirective(lines.map((l) => l.replaceAll('{it}', id)), await gate(n)), [])
    /** One more reply, `lines` as above, in a turn he did not start: his chat stays where he reads. */
    const comes = (lines: readonly string[]) => api('POST', `/api/v1/sessions/${sessionId}/messages`, { text: `snapshot-clean-turn:${lines.map((l) => l.replaceAll('{it}', id)).join('\n')}` })
    const close = () => api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { close: 'dropped' })
    /** His Undo of his last Acknowledge of the thread, as the Threads page sends it. */
    const takeBack = async () => { const { at, boxes } = (await thread()).ackUndo!.at(-1)!; await api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { unack: { at, boxes } }) }
    const card = (words: string) => panel.locator('.session-history').getByTestId('chat-thread-card').filter({ hasText: words }).last()
    return { panel, card, thread, unread, tell, comes, close, takeBack }
  }
  return chatOf
}

/** A reply on the chat's thread, for `comes`; `asks`: it ends on a question, `state="needs"` and the rest. */
export const part = (words: string, latest: string, asks = 'state="done"') => ['<walnut-card open="{it}"/>', words, `<walnut-card thread="{it}" ${asks} latest="${latest}"/>`]

/** His wheel over the chat till `el` ends `room` px over the message box, whose glass the chat runs on behind. */
export async function wheelTo(page: Page, hist: Locator, el: Locator, room: number) {
  const box = (await hist.boundingBox())!, end = box.y + box.height - await hist.evaluate((e) => parseFloat(getComputedStyle(e).getPropertyValue('--sp-composer-h')) || 0)
  await page.mouse.move(box.x + 12, box.y + box.height / 3)
  const off = async () => { const r = (await el.boundingBox())!; return Math.round(r.y + r.height + room - end) }
  await expect(async () => {
    const by = await off()
    if (Math.abs(by) > 10) await page.mouse.wheel(0, by)
    await framesDrawn(page, 6)
    expect(Math.abs(await off())).toBeLessThan(11)
  }).toPass({ timeout: 20_000 })
}

/**
 * From the next read on, the chat's history holds his lines `said` on thread `thread`, as Claude Code's own record does: the mock
 * CLI writes none after a card's turn, so each is put in as served, before the answer that echoes it. Without it a reload finds
 * no row of his, and a card that leaves his words to the chat would look right only here. Each has the uuid Claude Code writes it
 * under, which the thread keeps in its message's key (src/web/routes/session-chat.ts ownId).
 */
export async function keepsHisLines(page: Page, thread: string, said: readonly string[]) {
  const tasks = await page.evaluate(() => [...new Set(performance.getEntriesByType('resource').flatMap((e) => /\/api\/v1\/tasks\/([^/]+)\/threads/.exec(e.name)?.[1] ?? []))])
  const stored = (await Promise.all(tasks.map(async (id) => ((await (await page.request.get(`/api/v1/tasks/${id}/threads`)).json()) as { threads?: Array<{ id: string; messages: Array<{ text: string; key?: string }> }> }).threads ?? []))).flat()
  const lineOf = (words: string, i: number) => /^qm-u-(.+)$/.exec(stored.find((t) => t.id === thread)?.messages.find((m) => m.text === words)?.key ?? '')?.[1] ?? `his-line-${i}`
  await page.route(/\/api\/sessions\/[^/]+\/history/, async (r) => {
    const res = await r.fetch()
    const body = await res.json().catch(() => null) as { messages?: Array<{ role: string; text?: string; timestamp?: string }> } | null
    let put = 0
    for (const [i, words] of said.entries()) {
      const at = body?.messages?.findIndex((m) => m.role === 'assistant' && m.text?.includes(`processed your message: ${words}`)) ?? -1
      if (at < 0) continue
      body!.messages!.splice(at, 0, { role: 'user', text: words, timestamp: body!.messages![at]!.timestamp, msgId: lineOf(words, i), thread: { id: thread } } as never)
      put += 1
    }
    return put ? r.fulfill({ response: res, json: body }) : r.fulfill({ response: res })
  })
}
