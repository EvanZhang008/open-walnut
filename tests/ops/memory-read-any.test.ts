/**
 * memory_read answers a call that does not say which of its two documents, and one that looks for words.
 *
 * 2026-12-24: `{}` and `{"q":"discard"}` were refused (the second also on 2026-11-27, with a line
 * naming search, which the agents never read: their shell cut the answer). There are only two
 * documents, so nothing is gained by refusing: both are read, or the lines that hold the words.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MEMORY_PART_NOTE } from '../../src/lib/memory-doc-name.js'
import { cutTextRefusal } from '../../src/ops/answer.js'
import { executeOp, getOp } from '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'

const DOCS: Record<string, string | undefined> = {
  user: '# User\n- Never discard a draft\n- Tea, no sugar',
  global: '# Memory\n- The script can Discard an old draft\n- Deploy at noon',
}
let server: http.Server
let apiBase: string

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const doc = req.url!.split('/').pop()!
    const content = DOCS[doc]
    res.writeHead(content === undefined ? 404 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(content === undefined ? { error: { code: 'not_found', message: 'not found' } } : { memory: { path: `${doc}.md`, content, contentHash: 'h' } }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((r) => server.close(r)))

async function read(args: Record<string, unknown>) {
  const r = await executeOp('memory_read', args, { origin: LOCAL_ORIGIN, apiBase })
  if (!r.ok) throw new Error(r.message)
  return r.result as { memory: { content: string; contentHash?: string }; outcome: string; next: string; page?: { next?: string } }
}

describe('memory_read with no doc, or for words', () => {
  it('{} reads both, each under its file name, with no hash to write back', async () => {
    const r = await read({})
    expect(r.memory.content).toBe(`[memory/USER.md]\n\n${DOCS.user}\n\n[memory/MEMORY.md]\n\n${DOCS.global}\n\n${MEMORY_PART_NOTE}\n`)
    expect(r.memory.contentHash).toBeUndefined()
  })

  it('q answers the lines that hold every word, any case, and names search for the rest', async () => {
    const r = await read({ q: 'draft discard' })
    expect(r.memory.content).toBe(`[memory/USER.md]\n\n- Never discard a draft\n\n[memory/MEMORY.md]\n\n- The script can Discard an old draft\n\n${MEMORY_PART_NOTE}\n`)
    expect(r.outcome).toContain('2 lines')
    expect(r.next).toContain('search {"q":"draft discard"}')
    const one = await read({ doc: 'global', q: 'discard' })
    expect(one.memory.content).not.toContain('USER.md')
    const none = await read({ q: 'zebra' })
    expect(none.memory.content).toBe(`${MEMORY_PART_NOTE}\n`)
    expect(none.outcome).toContain('0 lines')
  })

  it('one document as before: whole, with its hash', async () => {
    const r = await read({ doc: 'user' })
    expect(r.memory).toMatchObject({ content: DOCS.user, contentHash: 'h' })
  })

  it('a document never written is left out of both, and is still said to be missing when named', async () => {
    const kept = DOCS.global
    DOCS.global = undefined
    try {
      expect((await read({})).memory.content).toBe(`[memory/USER.md]\n\n${DOCS.user}\n\n${MEMORY_PART_NOTE}\n`)
      await expect(read({ doc: 'global' })).rejects.toThrow(/not found/)
      await expect(read({ doc: 'global', q: 'tea' })).rejects.toThrow(/not found/)
      expect((await read({})).outcome).not.toContain('MEMORY.md')
    } finally { DOCS.global = kept }
  })

  it('a text put together for the read is never written back as a document', async () => {
    for (const args of [{}, { q: 'draft' }, { q: 'zebra' }, { doc: 'global', q: 'zebra' }, { doc: 'user', q: 'discard' }, { section: 'User' }]) {
      const { content } = (await read(args)).memory
      expect(cutTextRefusal(getOp('memory_write')!, { doc: 'global', content }), JSON.stringify(args)).toMatch(/^memory_write refused/)
    }
    expect(cutTextRefusal(getOp('memory_write')!, { doc: 'user', content: (await read({ doc: 'user' })).memory.content })).toBeUndefined()
  })

  it('section is taken from each document, before the words are looked for', async () => {
    const kept = { ...DOCS }
    DOCS.user = '# User\n## Drafts\n- keep the old one\n## Tea\n- old leaves'
    DOCS.global = '# Memory\n## Drafts\n- an old script\n- a new one'
    try {
      expect((await read({ section: 'Drafts', q: 'old' })).memory.content).toBe(`[memory/USER.md]\n\n- keep the old one\n\n[memory/MEMORY.md]\n\n- an old script\n\n${MEMORY_PART_NOTE}\n`)
      expect((await read({ section: 'Drafts' })).memory.content).toContain('[memory/MEMORY.md]\n\n## Drafts\n- an old script')
      const none = await read({ section: 'Nowhere', q: 'old' }) as unknown as { page: { error: string; sections: string[] } }
      expect(none.page.error).toContain('No section "Nowhere"')
      expect(none.page.sections).toContain('## Tea')
    } finally { Object.assign(DOCS, kept) }
  })

  it('a page of both reads on with a call that still names no doc', async () => {
    const kept = DOCS.global
    DOCS.global = `# Memory\n${'- a line of memory\n'.repeat(400)}`
    try {
      const r = await read({ limit: 1000 })
      expect(r.page!.next).toMatch(/^memory_read \{"offset":\d+,"limit":1000\}$/)
    } finally { DOCS.global = kept }
  })
})
