/**
 * `?known=<digest>` (src/web/routes/threads-known-digest.ts): the web's Threads poll is answered
 * `{ unchanged: true, digest }` only when the answer's bytes are the ones it holds, and a read
 * without it is never touched (the frozen /api/v1: the phone and every agent read it as before).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { answerDigest, answerUnchangedWhenKnown, knownAnswerText } from '../../../src/web/routes/threads-known-digest.js'

const sha = (text: string) => answerDigest(text)

/** A stand-in Response: what res.send was handed, the status and Content-Type it had. */
function fakeRes(status = 200, type = 'application/json; charset=utf-8') {
  const sent: unknown[] = []
  const res = {
    statusCode: status,
    get: (h: string) => (h.toLowerCase() === 'content-type' ? type : undefined),
    send(body?: unknown) { sent.push(body); return res },
  }
  return { res: res as unknown as Response & typeof res, sent }
}
const req = (query: Record<string, unknown>) => ({ query }) as unknown as Request

describe('the digest of an answer', () => {
  it('is the same for the same text, built anew, and changes with any one character', () => {
    const body = { threads: [{ id: 'th-a00001', title: 'Caf\u00e9 \u{1F600}', messages: Array.from({ length: 50 }, (_, i) => ({ id: `tm-${i}`, text: 'apples '.repeat(40) })) }] }
    const text = JSON.stringify(body)
    expect(answerDigest(JSON.stringify(JSON.parse(text)))).toBe(answerDigest(text))
    expect(answerDigest(text)).toMatch(new RegExp(`^${text.length}\\.[0-9a-z_-]+$`, 'i'))
    // Every position, one character changed (same length): the hash part tells them apart.
    const seen = new Set([answerDigest(text)])
    for (let i = 1; i < text.length - 1; i += 97) seen.add(answerDigest(`${text.slice(0, i)}${text[i] === 'x' ? 'y' : 'x'}${text.slice(i + 1)}`))
    expect(seen.size).toBe(1 + Math.ceil((text.length - 2) / 97))
  })

  it('answers unchanged only for the very digest, else the whole text with its digest first', () => {
    const text = '{"task_id":"t1","threads":[{"id":"th-a00001"}],"closed_count":0}'
    const d = sha(text)
    expect(knownAnswerText(text, d)).toBe(`{"unchanged":true,"digest":"${d}"}`)
    for (const known of ['', 'x', d.slice(0, -1), `${d}x`]) {
      const out = knownAnswerText(text, known)
      expect(out).toBe(`{"digest":"${d}",${text.slice(1)}`)
      expect(JSON.parse(out)).toEqual({ digest: d, ...JSON.parse(text) })
    }
    expect(knownAnswerText('{}', '')).toBe(`{"digest":"${sha('{}')}"}`)
  })

  it('leaves an answer that already has a `digest` key as it is, never a second one', () => {
    for (const text of ['{"digest":"theirs","threads":[]}', '{"threads":[{"id":"th-a00001","digest":"x"}]}']) {
      expect(knownAnswerText(text, '')).toBe(text)
      expect(knownAnswerText(text, answerDigest(text))).toBe(text)
    }
    // A message's words that say "digest": inside a string its quotes are escaped, so it is no key.
    const words = JSON.stringify({ threads: [{ text: 'the "digest": weekly' }] })
    expect(knownAnswerText(words, '')).toBe(`{"digest":"${sha(words)}",${words.slice(1)}`)
  })

  const bunHash = (globalThis as { Bun?: { hash: Record<string, unknown> } }).Bun?.hash
  it.runIf(!!bunHash)('uses SHA-256 where XXH3 is missing, and a hash that throws answers the text whole', () => {
    const text = '{"threads":[{"id":"th-a00001"}]}'
    const orig = bunHash!.xxHash3
    try {
      bunHash!.xxHash3 = undefined
      expect(answerDigest(text)).toMatch(new RegExp(`^${text.length}\\.[A-Za-z0-9_-]{43}$`))
      bunHash!.xxHash3 = () => { throw new Error('no hash here') }
      const f = fakeRes()
      answerUnchangedWhenKnown(req({ known: 'x' }), f.res)
      f.res.send(text)
      expect(f.sent).toEqual([text])
    } finally { bunHash!.xxHash3 = orig }
    expect(answerDigest(text)).not.toMatch(/^\d+\.[A-Za-z0-9_-]{43}$/)
  })
})

describe('the opt-in', () => {
  it('without `known`, res.send is left as it was: the answer is byte for byte the old one', () => {
    for (const query of [{}, { open: '1' }, { known: ['a', 'b'] }]) {
      const { res } = fakeRes()
      const before = res.send
      answerUnchangedWhenKnown(req(query), res)
      expect(res.send).toBe(before)
    }
  })

  it('with `known`, only a 200 JSON object text is replaced; an error or other body goes as it is', () => {
    const text = '{"threads":[]}'
    const ok = fakeRes()
    answerUnchangedWhenKnown(req({ known: sha(text) }), ok.res)
    ok.res.send(text)
    expect(ok.sent).toEqual([`{"unchanged":true,"digest":"${sha(text)}"}`])

    const err = '{"error":"not_org_node"}'
    for (const [status, type, body] of [[409, 'application/json', err], [200, 'text/plain', 'hello'], [200, 'application/json', '[1,2]'], [200, 'application/json', Buffer.from(text)]] as const) {
      const f = fakeRes(status, type)
      answerUnchangedWhenKnown(req({ known: '' }), f.res)
      f.res.send(body)
      expect(f.sent).toEqual([body])
    }
  })

  it('is installed by the threads list route alone, before the handler reads anything', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../../src/web/routes/org-threads-v1.ts'), 'utf8')
    expect(src.match(/answerUnchangedWhenKnown\(req, res\)/g)).toHaveLength(1)
    expect(src).toMatch(/orgThreadsV1Router\.get\('\/tasks\/:id\/threads', (?:leaderOnly, |fromCopyOr\(leaderOnly\), )?route\(async \(req, res\) => \{\n(?:\s*\/\/.*\n)*\s*answerUnchangedWhenKnown\(req, res\)\n/)
  })
})
