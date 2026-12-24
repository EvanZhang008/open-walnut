/**
 * Walnut opens no card for his chat: the session does, with thread_create {from: "chat"} (2026-12-19).
 * The mock CLI said `{thread}` as the id its message's hint names and, with none, a made-up id, so nine
 * browser specs waited for a card no one had opened (nightly, 2026-12-22). Now `{thread}` is the thread
 * the session opens itself, and a failed open is said in the reply. Guard: that is the one way any
 * directive of the mock fills `{thread}`. Invented garden data.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { onItsThread } from './mock-claude-chat-thread.mjs'

const SID = 'aaaaaaaa-0000-4000-8000-00000000c4a7'
const WORDS = '<walnut-card open="{thread}"/>\nForty centimetres.\n<walnut-card thread="{thread}" state="answered" title="Bed soil"/>'
const ID = 'th-0000c4a70001'
let server: http.Server | undefined
const saved = process.env.OPEN_WALNUT_API_URL

afterEach(async () => {
  if (saved === undefined) delete process.env.OPEN_WALNUT_API_URL
  else process.env.OPEN_WALNUT_API_URL = saved
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = undefined
})

/** A server holding his message as chat; its open answers `opens` in turn. */
async function walnut(opens: Array<{ status: number; body: unknown }>, stages: string[] = []) {
  const posts: Array<{ path?: string; caller?: unknown; body: Record<string, unknown> }> = []
  server = http.createServer((req, res) => {
    let text = ''
    req.on('data', (d) => { text += String(d) })
    req.on('end', () => {
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      if (req.method === 'POST') { posts.push({ path: req.url, caller: req.headers['x-walnut-caller-sid'], body: JSON.parse(text) as Record<string, unknown> }); const o = opens.shift()!; send(o.status, o.body) }
      else if (req.url?.endsWith('/threads')) send(200, { threads: [{ id: 'th-held', chatOnly: 'x', messages: [{ text: 'How deep is the bed?', ...(stages.length ? { key: 'qm-1' } : { req: 7 }) }] }] })
      else if (req.url?.endsWith('/queue')) send(200, { messages: [{ id: 'qm-1', stage: stages.length > 1 ? stages.shift() : stages[0] }] })
      else send(200, { session: { task_id: 'garden' } })
    })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  process.env.OPEN_WALNUT_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return posts
}
const say = async (message: string) => { const lines: unknown[] = []; const said = await onItsThread(WORDS, { message, sid: SID, emit: (l: unknown) => { lines.push(l) } }); return { said, lines: JSON.stringify(lines) } }

describe('the thread a stand-in session writes on', () => {
  it('his chat: the session opens it by the call, again until Walnut knows it read his line, and writes on the id it got', async () => {
    const posts = await walnut([{ status: 409, body: { error: 'not held this turn' } }, { status: 201, body: { thread: { id: ID }, took: [{ id: 'tm-1' }] } }])
    const { said, lines } = await say('How deep is the bed?')
    expect(said).toBe(WORDS.replaceAll('{thread}', ID))
    expect(posts).toHaveLength(2)
    expect(posts[1]).toMatchObject({ path: '/api/v1/tasks/garden/threads/open', caller: SID, body: { from: 'chat', title: 'Bed soil', messages: ['#7'] } })
    expect(lines).toContain('mcp__walnut__thread_create')
  })

  it('his line still in the queue: no call until the CLI took it, as Walnut reads it (2026-12-23: a create 1 ms too early took nothing)', async () => {
    const stages = ['waiting', 'written', 'taken']
    const posts = await walnut([{ status: 201, body: { thread: { id: ID }, took: [{ id: 'tm-1' }] } }], stages)
    expect((await say('How deep is the bed?')).said).toBe(WORDS.replaceAll('{thread}', ID))
    expect(posts).toHaveLength(1)
    expect(stages).toEqual(['taken'])
  })

  it('typed on a card: the thread his hint names, no call', async () => {
    const posts = await walnut([])
    expect((await say(`filed under thread ${ID}\nand the peas?`)).said).toContain(`open="${ID}"`)
    expect(posts).toEqual([])
  })

  it('the list of the open threads that rides his chat names no thread of his message', async () => {
    const held = `<system-reminder>\nWalnut (threads-held): Your 1 open thread:\n- th-0000c4a7beef "Pea net": up\n</system-reminder>`
    const own = `<system-reminder>\nWalnut (threads): filed under thread ${ID} "Bed soil"\n</system-reminder>`
    await walnut([{ status: 201, body: { thread: { id: ID }, took: [{ id: 'tm-1' }] } }])
    expect((await say(`How deep is the bed?\n${held}`)).said).toBe(WORDS.replaceAll('{thread}', ID))
    expect((await say(`and the peas?\n${held}\n${own}`)).said).toBe(WORDS.replaceAll('{thread}', ID))
  })

  it('an open that fails, or takes none of his messages, is said in the reply: never a made-up id', async () => {
    await walnut([{ status: 400, body: { error: 'needs a title' } }])
    expect((await say('How deep is the bed?')).said).toMatch(/^MOCK SESSION: thread_create from chat failed: 400 .*needs a title/)
  })
})

describe('guard: the mock fills {thread} this one way', () => {
  it('no directive of mock-claude.mjs replaces it, or falls back to an id, by itself', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'mock-claude.mjs'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    expect(src, 'say it through onItsThread (mock-claude-chat-thread.mjs)').not.toMatch(/\{thread\}|th-0{6,}/)
    expect(src).toContain('onItsThread')
  })
})
