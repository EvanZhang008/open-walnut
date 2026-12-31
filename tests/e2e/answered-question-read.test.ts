/**
 * A question of the node's that is its thread's first post is read by his answer to it, though he answered within the
 * time it takes to read it (src/core/org/opener-answered.ts): read anew, the card asks him to read the answer alone.
 * A real server and the real Threads page, on made-up garden data, with no browser.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('answered-question-read', { IS_EPHEMERAL: true }))
const page = vi.hoisted(() => ({ flags: {} as Record<string, boolean>, bus: new Map<string, Set<(d: unknown) => void>>() }))
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  return {
    useEvent: (name: string, fn: (d: unknown) => void) => {
      const ref = useRef(fn); ref.current = fn
      useEffect(() => { const heard = (d: unknown) => ref.current(d); if (!page.bus.has(name)) page.bus.set(name, new Set()); page.bus.get(name)!.add(heard); return () => { page.bus.get(name)!.delete(heard) } }, [name])
    },
    useWebSocket: () => ({}),
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => {
  const { experimentalEnabled } = await import('../../src/core/experimental')
  return { ...(await orig<Record<string, unknown>>()), useExperimentalFlags: () => page.flags, useExperimental: (k: string) => experimentalEnabled(page.flags, k as never), experimentOnAt: () => undefined, experimentalOn: (k: string) => experimentalEnabled(page.flags, k as never) }
})
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
import { WALNUT_HOME } from '../../src/constants.js'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads, rewriteThreads, setThreadAnswers } from '../../src/core/org/threads-store.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { installPanelDom, click, reactProps } from '../web/helpers/panel-dom'

let server: Server, root: string
let act: typeof import('react').act, mount: (node: string, owner: unknown) => Promise<void>, unmount: () => Promise<void>
let host: HTMLElement
const rest = (ms = 60) => new Promise<void>((r) => { setTimeout(r, ms) })
const OFF = ['threads_time_view', 'threads_cards_tree', 'threads_pop_up', 'threads_organize', 'threads_audit']
let followUp: (threadId: string, text: string, images?: unknown, box?: { re?: string; at?: string; replies?: string[] }, took?: unknown, seen?: unknown, press?: { ask: string; pick?: string }) => Promise<boolean>
let NODE = ''
/** The page's switches, on the server too. */
const switches = async () => {
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: page.flags }) })
  expect(res.status).toBe(200)
}

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  page.flags = Object.fromEntries(EXPERIMENTAL_FEATURES.filter((f) => /^(threads|letters_as|chat)/.test(f.id)).map((f) => [f.id, !OFF.includes(f.id)]))
  await switches()
  const real = globalThis.fetch
  installPanelDom()
  globalThis.fetch = (async (u: string, o?: RequestInit) => { const url = typeof u === 'string' && u.startsWith('/') ? `${root}${u}` : u; const { signal: _s, ...rest } = o ?? {}; return real(url, rest) }) as typeof fetch
  const React = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  act = React.act
  const h = React.createElement
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
  const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
  const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
  const { CHAT_IN_VIEW, ChatBeside } = await import('../../web/src/components/org/thread-chat-beside')
  function Pane({ node, owner }: { node: string; owner: unknown }) {
    const state = useOrgThreads(node, true)
    return h(ChatBeside.Provider, { value: CHAT_IN_VIEW }, h(OrgThreads, { name: 'Garden', owner: owner as never, state, onFollowUp: ((...a: Parameters<typeof followUp>) => followUp(...a)) as never, place: 'chat-pane' }))
  }
  let r: { render(n: unknown): void; unmount(): void } | null = null
  unmount = async () => { await act(async () => { r?.unmount() }); r = null; host?.remove(); resetOrgThreadsForTest() }
  mount = async (node, owner) => {
    NODE = node
    host = document.createElement('div'); document.body.appendChild(host)
    r = createRoot(host as never) as never
    await act(async () => { r!.render(h(MemoryRouter, null, h(Pane, { node, owner }))); await rest(300) })
    for (let i = 0; i < 40 && /Loading threads/.test(host.textContent ?? ''); i++) await act(async () => { await rest(100) })
    await act(async () => { await rest(300) })
  }
}, 120_000)
afterAll(async () => { await unmount?.(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

const changed = async () => { await act(async () => { for (const f of [...(page.bus.get('org-threads:changed') ?? [])]) f({ taskId: NODE }); await rest(300) }) }
const cardOf = (id: string) => host.querySelector(`[data-testid="org-thread"][data-thread-id="${id}"]`)
let n = 0
async function lead() {
  const task = (await addTask({ title: `Garden ${++n}`, project: `Garden${n}`, source: 'local', org_role: 'lead' } as never)).task
  const sid = `sess-garden-${n}`
  await createSessionRecord(sid, task.id, `Garden${n}`)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  // What the page says of a press goes with it, as its own send carries it: which question, and which option.
  followUp = async (threadId, text, _i, box, _took, _seen, press) => { await fileThreadMessage(task.id, { text, via: 'thread', threadId, at: new Date().toISOString(), ...(press ? { press } : {}), ...(box ? { re: box.re, reAt: box.at, reReplies: box.replies } : {}) } as never); await rest(5); void changed(); return true }
  const op = async (name: string, args: Record<string, unknown>) => { const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid }); if (!out.ok) throw new Error(out.message); return out.result as Record<string, any> }
  const his = async (text: string, threadId?: string) => (await fileThreadMessage(task.id, { text, via: threadId ? 'thread' : 'chat', ...(threadId ? { threadId } : {}), at: new Date().toISOString() } as never)).thread.id
  const ends = async (reply: string) => applyReplyCards({ task: await getTask(task.id), sessionId: sid, reply, endedAt: new Date().toISOString() } as never)
  return { id: task.id, sid, op, his, ends, open: () => mount(task.id, { ...task, session_id: sid }), thread: async (id: string) => (await readThreads(task.id)).threads.find((t) => t.id === id)! }
}
const type = async (el: Element, text: string) => { const ta = el.querySelector('textarea')!; await act(async () => { (ta as any).value = text; (reactProps(ta).onChange as any)({ target: ta, currentTarget: ta }); await rest(50) }) }
const press = async (el: Element | null | undefined, why: string) => { expect(el, why).toBeTruthy(); await act(async () => { click(el!); await rest(500) }) }
const unfold = async () => { for (let i = 0; i < 6; i++) { const shut = [...host.querySelectorAll('[aria-expanded="false"]:not([aria-haspopup])')].filter((x) => !x.closest('[data-testid="org-thread-entry"]')); if (!shut.length || i > 3) return; for (const x of shut) await act(async () => { click(x); await rest(80) }) } }
const again = async (l: { open(): Promise<void> }, id?: string) => { await unmount(); await l.open(); if (id && !cardOf(id)) { await unfold() } }


const line = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const WORDS = 'Which grows faster?'
const ANSWER = 'The first one grows faster.'
const A = 'Larch', B = 'Oak'
const QUESTION = 'Which tree for the corner? The larch is in stock and the oak comes in May.'

describe.each([['the card', false], ['the lighter card', true]] as const)('%s: a question he answered at once', (_card, light) => {
  beforeAll(async () => { page.flags = { ...page.flags, threads_light_card: light }; await switches() })
  it.each(['press', 'words'] as const)('answered by %s: it never asks him to read it again, the page read anew', async (how) => {
    const l = await lead()
    const id = (await l.op('thread_create', { request: { title: 'Say where this stands' }, title: 'Pick a tree', text: `${QUESTION} Once you pick, I order it and plant it.`, from: 'node', user_kind: 'user_own', user_kind_why: 'his garden', options: [{ label: A, description: 'In stock now', recommended: true }, { label: B, description: 'It comes in May' }] })).thread.id as string
    await l.open()
    if (how === 'press') await press([...cardOf(id)!.querySelectorAll('button')].find((b) => line(b) === B), B)
    else {
      const field = [...cardOf(id)!.querySelectorAll('textarea')].map((x) => x.closest('.reply-composer')!).pop()!
      await type(field, WORDS); await press(field.querySelector('[data-testid*="send"], button[aria-label*="Send"]') ?? field.querySelector('button:last-of-type'), 'send')
    }
    await act(async () => { await rest(800) }); await changed()
    await l.ends(`${ANSWER}\n\n<walnut-card thread="${id}" state="answered" latest="Answered"/>`)
    await again(l, id)
    if (light) {
      // The answer alone says it needs him, with its key; the question and his answer to it are behind one line.
      const needs = [...cardOf(id)!.querySelectorAll('[data-testid="org-request-response"][data-needs-him]')]
      expect(needs.map((x) => [line(x.querySelector('[data-testid="org-thread-reply"]')), !!x.querySelector('[data-testid="org-response-ack"]')]), 'the answer alone asks him to read it').toEqual([[ANSWER, true]])
      expect(cardOf(id)!.querySelectorAll('[data-testid="org-response-ack"]')).toHaveLength(1)
      expect(line(cardOf(id)!)).not.toContain(QUESTION)
      expect(cardOf(id)!.querySelectorAll('[data-testid="org-request-earlier"][aria-expanded="false"]')).toHaveLength(1)
      expect(cardOf(id)!.querySelector('[data-testid="org-thread-decided-options"]')).toBeNull()
      await unmount()
      return
    }
    const asks = [...cardOf(id)!.querySelectorAll('[data-testid="org-thread-entry"]')].filter((b) => b.querySelector('[data-testid="org-thread-entry-ack"]')).map(line)
    expect(asks.length, 'the answer alone asks him to read it').toBe(1)
    expect(asks[0]).toContain(ANSWER)
    // The question is the line it folded to, his answer at its end, and nowhere whole.
    const fold = [...cardOf(id)!.querySelectorAll('[data-testid="org-request-read"].is-answered')]
    expect(fold.map((x) => [line(x).startsWith(QUESTION), x.getAttribute('aria-expanded')])).toEqual([[true, 'false']])
    expect(asks[0]!.split(QUESTION)).toHaveLength(2)
    expect(cardOf(id)!.querySelector('[data-testid="org-thread-decided-options"]')).toBeNull()
    await unmount()
  }, 90_000)
})

/**
 * Words typed under one message of a Request reply to all of it (src/core/org/request-replied.ts): once a reply is sent, no
 * other message of that Request may still say Needs you or keep its key, since nothing in it waits for the user any more.
 */
describe.each([['the card', false], ['the lighter card', true]] as const)('%s: words typed under one message of a Request', (_card, light) => {
  beforeAll(async () => { page.flags = { ...page.flags, threads_light_card: light }; await switches() })
  it('take every key of that Request away and leave the other Request its own, the page read anew too', async () => {
    const l = await lead(), id = await l.his('Is the first bed planted?'), at = (min: number) => new Date(Date.now() - (90 - min) * 60_000).toISOString()
    const SAYS = ['The first bed holds six quinces.', 'The second bed holds a medlar.', 'The gate is painted green.']
    const mine = (i: number, req: number, asks: string) => ({
      id: `tm-0000000e0${n}${i}`, at: at(i * 10), text: `Garden question ${i}?`, via: 'chat', ownAnswer: true, req, round: req === 1 ? 'A' : 'B', ...(asks ? { asks } : {}),
      answer: { text: SAYS[i - 1]!, at: at(i * 10 + 1) },
      replies: [{ id: `rp-0000000e0${n}${i}`, name: req === 1 ? `A${i}` : 'B1', kind: 'answer', from: 'answer', at: at(i * 10 + 1), filedAt: at(i * 10 + 1), text: SAYS[i - 1]! }],
    })
    await rewriteThreads(l.id, (file) => ({ file: { ...(file as object), threads: (file as { threads: object[] }).threads.map((t) => ({ ...t, title: 'The garden', titled: true, state: 'answered', messages: [mine(1, 1, 'The beds'), mine(2, 1, ''), mine(3, 2, 'The gate')] })) }, ids: new Set([id]) }) as never)
    // As his send from a box is filed: with the box, and the one reply he pressed Reply on.
    followUp = async (threadId, text, _i, box) => { const b = box as { re?: string; at?: string; replies?: string[]; reply?: string } | undefined; await fileThreadMessage(l.id, { text, via: 'follow-up', threadId, at: new Date().toISOString(), re: b?.re, reAt: b?.at, reReplies: b?.replies, ...(b?.reply ? { reReply: { id: b.reply } } : {}) } as never); return true }
    await l.open()
    const keyOf = (says: string) => [...cardOf(id)!.querySelectorAll('[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]')].find((k) => line(k.closest('[data-testid="org-request-response"], [data-testid="org-thread-entry"]')).startsWith(says))
    const waits = () => SAYS.filter(keyOf)
    expect(waits()).toEqual(SAYS)
    let under: Element = keyOf(SAYS[0]!)!
    while (!under.querySelector('[data-testid="org-thread-box-reply"]')) under = under.parentElement!
    await press(under.querySelector('[data-testid="org-thread-box-reply"]'), 'its Reply')
    const field = cardOf(id)!.querySelector('textarea')!.closest('.reply-composer')!
    await type(field, 'And the third bed?'); await press(field.querySelector('[data-testid*="send"], button[aria-label*="Send"]') ?? field.querySelector('button:last-of-type'), 'send')
    await act(async () => { await rest(800) }); await changed()
    expect(waits(), 'the page he wrote on').toEqual([SAYS[2]])
    await again(l, id)
    expect(waits(), 'read anew').toEqual([SAYS[2]])
    await unmount()
  }, 90_000)
})
