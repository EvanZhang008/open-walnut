/** `walnut search-web`: which service answers, what it prints, and what a refusal looks like. No network. */
import { describe, expect, it } from 'vitest'
import { readExa, runSearchWebCli } from '../../src/providers/search-web.js'

const EXA_TEXT = [
  'Title: Tide tables\nURL: https://example.org/tides\nPublished: 2026-03-04T01:02:03.000Z\nAuthor: N/A\nHighlights:\nHigh water at noon.\n\n---\n\nStill the first page.',
  'Title: Second\nURL: https://example.org/second\nPublished: N/A\nAuthor: N/A\nHighlights:\nOther text.',
].join('\n\n---\n\n')
const sse = (result: unknown) => `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`
const exaOk = () => new Response(sse({ content: [{ type: 'text', text: EXA_TEXT }] }))
const exaBusy = () => new Response(sse({ isError: true, content: [{ type: 'text', text: "You've hit Exa's free MCP rate limit. Sign in" }] }))
const parallelOk = () => new Response(JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify({ results: [{ url: 'https://example.org/p', title: 'P', publish_date: null, excerpts: ['one', 'two'] }] }) }] } }))
const parallelBusy = () => new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }))

async function run(argv: string[], answers: Array<() => Response | Promise<Response>>) {
  const asked: string[] = []
  let out = ''
  let err = ''
  let slept = 0
  const code = await runSearchWebCli(argv, {
    fetch: (async (url: string) => { asked.push(new URL(url).hostname); return answers[asked.length - 1]() }) as unknown as typeof fetch,
    sleep: async () => { slept++ },
    out: (s) => { out += s },
    err: (s) => { err += s },
  })
  return { code, out, err, asked, slept }
}

describe('walnut search-web', () => {
  it('prints the results of the first service, with its dates', async () => {
    const r = await run(['tide', 'tables'], [exaOk])
    expect(r.code).toBe(0)
    expect(r.asked).toEqual(['mcp.exa.ai'])
    expect(r.out).toContain('1. Tide tables\n   https://example.org/tides (2026-03-04)')
    expect(r.out).toContain('2. Second')
  })

  it('keeps a rule line inside a page with its page', () => {
    expect(readExa(EXA_TEXT).map((x) => x.title)).toEqual(['Tide tables', 'Second'])
    expect(readExa(EXA_TEXT)[0].text).toContain('Still the first page.')
  })

  it('asks the second service when the first is rate limited or down', async () => {
    for (const first of [exaBusy, () => new Response('', { status: 503 }), () => new Response('<html>'), () => Promise.reject(new Error('no route'))]) {
      const r = await run(['q', '--json'], [first, parallelOk])
      expect(r.code).toBe(0)
      expect(JSON.parse(r.out)).toMatchObject({ service: 'Parallel', results: [{ url: 'https://example.org/p', text: 'one\n\ntwo' }] })
    }
  })

  it('waits once and tries again only when a service was busy, then says why it failed', async () => {
    const busy = await run(['q'], [exaBusy, parallelBusy, exaOk])
    expect([busy.code, busy.slept]).toEqual([0, 1])
    const down = await run(['q'], [() => new Response('', { status: 500 }), () => new Response('', { status: 500 })])
    expect([down.code, down.slept]).toEqual([1, 0])
    expect(down.err).toContain('Exa: HTTP 500; Parallel: HTTP 500')
  })

  it('refuses wrong usage and asks nobody', async () => {
    for (const argv of [[], ['q', '--limit', '0'], ['q', '--limit'], ['q', '--nope']]) {
      const r = await run(argv, [])
      expect([r.code, r.asked.length]).toEqual([2, 0])
    }
    expect((await run(['--', '--nope'], [exaOk])).code).toBe(0)
  })
})
