/**
 * A write whose client went away before the answer ends on the server too (src/web/client-gone.ts).
 * 2026-12-23: a live draft the page dropped returned without an answer, so its op id read as running
 * until the process stopped; the stop waited its full second for it, sent no `released`, and recorded
 * it as a write the restart cut (31 of 32 such records in a day).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline, Readable } from 'node:stream'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { opIdMiddleware } from '../../../src/web/middleware/op-id.js'
import { endForGoneClient } from '../../../src/web/client-gone.js'
import { _setLedgerFileForTesting, markOpsCutByStop, settleOpsInFlight } from '../../../src/core/offline-merge/ledger.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-op-gone-'))
let server: Server
let runs = 0
let onRun: (() => void) | null = null
let onEnd: (() => void) | null = null

beforeEach(async () => {
  runs = 0
  _setLedgerFileForTesting(path.join(tmp, `ops-${Math.random().toString(36).slice(2)}.sqlite`))
  const app = express()
  app.use(opIdMiddleware({ home: '/data/marina' }))
  app.post('/draft', async (_req, res) => {
    runs++
    if (runs > 1) { res.json({ run: runs }); return }
    await new Promise<void>((gone) => { res.on('close', gone); onRun?.() })
    endForGoneClient(res)
    onEnd?.()
  })
  app.post('/speak', (_req, res) => {
    runs++
    if (runs > 1) { res.json({ run: runs }); return }
    res.status(200).flushHeaders()
    pipeline(new Readable({ read() { /* never ends: more audio is on its way */ } }), res, (err) => {
      if (err) endForGoneClient(res)
      onEnd?.()
    })
  })
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', r) })
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((r) => server.close(() => r()))
  _setLedgerFileForTesting(null)
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const post = (route: '/draft' | '/speak', signal?: AbortSignal) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, {
  method: 'POST', headers: { 'x-walnut-op-id': 'op-marina-1' }, signal,
})

describe('a write whose client went away', () => {
  it('holds up no stop, is no write the restart cut, and runs when it is sent again', async () => {
    const running = new Promise<void>((r) => { onRun = r })
    const ended = new Promise<void>((r) => { onEnd = r })
    const leave = new AbortController()
    const first = post('/draft', leave.signal).catch((e: Error) => e.name)
    await running
    leave.abort()
    expect(await first).toBe('AbortError')
    await ended

    expect(await settleOpsInFlight(50)).toBe(0)
    expect(markOpsCutByStop()).toEqual({ marked: 0, notKept: 0 })
    const again = await post('/draft')
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ run: 2 })
  })

  it('an answer cut short after its headers is not kept as the whole one', async () => {
    const ended = new Promise<void>((r) => { onEnd = r })
    const leave = new AbortController()
    const cut = await post('/speak', leave.signal)
    expect(cut.status).toBe(200)
    leave.abort()
    await cut.text().catch(() => '')
    await ended

    expect(await settleOpsInFlight(50)).toBe(0)
    expect(markOpsCutByStop()).toEqual({ marked: 0, notKept: 0 })
    expect(await (await post('/speak')).json()).toEqual({ run: 2 })
  })

  it('every write route that stops because its client is gone ends its answer', () => {
    const fine: Record<string, string> = {
      'stt.ts: if (res.writableEnded || res.destroyed) return;': 'a stream writer; the handler ends the stream after it',
      'browser-v1.ts: if (res.destroyed || req.socket.destroyed) return undefined': 'run() answers after it',
      'git-http.ts: if (req.socket.destroyed || res.destroyed) return': 'git over HTTP, mounted outside /api: no op id',
    }
    const dir = path.join(ROOT, 'src/web/routes')
    const silent: string[] = []
    const seen = new Set<string>()
    let checked = 0
    for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
      let method = ''
      const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n')
      lines.forEach((line, i) => {
        const route = /^\w*[rR]outer\.(get|post|put|patch|delete|all|use)\(/.exec(line)
        if (route) method = route[1]
        else if (/^(export )?(async )?(function|const|class) /.test(line)) method = ''
        if (!method || method === 'get' || method === 'use') return
        const gone = /\bif \(.*(\bsignal\.aborted|\bres\.destroyed|!res\.writable)\b.*\)/.test(line)
        if (!gone) return
        // It returns there (on this line or the next), or answers only a client still there.
        const quits = /\breturn\b/.test(line) || (line.trimEnd().endsWith('{') && /^\s*return\b/.test(lines[i + 1] ?? ''))
        if (!quits && !/!\w+\.signal\.aborted\) res\./.test(line)) return
        checked++
        const key = `${file}: ${line.trim()}`
        if (fine[key]) { seen.add(key); return }
        if (!`${line}${lines[i + 1] ?? ''}`.includes('endForGoneClient(res)')) silent.push(key)
      })
    }
    expect(checked).toBeGreaterThanOrEqual(10)
    expect(silent, 'end the answer with endForGoneClient(res) (src/web/client-gone.ts)').toEqual([])
    expect([...seen].sort(), 'an exemption whose line is gone').toEqual(Object.keys(fine).sort())
    // The shape no such line shows: a piped answer. (A call the companion forwards stays held on purpose:
    // the leader may still run it, and it is not told the op id, so a resend would be a second write.)
    expect(fs.readFileSync(path.join(dir, 'voice-v1.ts'), 'utf8')).toMatch(/pipeline\(stream, res, \(err\) => \{[\s\S]*?if \(err\) endForGoneClient\(res\)/)
  })
})
