/**
 * A browser step refused the same way again logs at info, not warn (src/web/routes/browser-refusal.ts).
 * 2026-11-29: an agent outside any task asked a tab's text every 2 s for 90 s while the tab could not be
 * reached (`page_not_ready`), 34 `POST /api/v1/browser/act → 409` warn lines, until the log-spike
 * alarm rang.
 *
 * The class guard: every place under src/web that turns a BrowserError into an answer goes through
 * sendBrowserRefusal, and every browser route that sends a gate's refusal goes through
 * sendBrowserAnswer, so a new one cannot log a warn line per retry again. The real server path is in
 * tests/e2e/browser-control.test.ts.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { EventEmitter } from 'node:events'
import { resetFinalAnswersForTest } from '../../src/core/hosts/repeat-answers.js'
import { requestLogger } from '../../src/web/middleware/request-logger.js'
import { sendBrowserRefusal } from '../../src/web/routes/browser-refusal.js'
import { log } from '../../src/logging/index.js'

const URL = '/api/v1/browser/act'
const UNREACHED = 'Walnut could not reach this page (the browser keeps the extension out of it, or it stopped answering): reload the tab and try again.'

interface Fired { warn: number; info: number; body: Record<string, unknown> }

function fire(opts: { status?: number; code?: string; message?: string; body?: Record<string, unknown>; caller?: string } = {}): Fired {
  const status = opts.status ?? 409
  const warn = vi.spyOn(log.web, 'warn')
  const info = vi.spyOn(log.web, 'info')
  const res = new EventEmitter() as unknown as Response & EventEmitter
  const sent: Record<string, string> = {}
  let json: Record<string, unknown> = {}
  const r = res as unknown as Record<string, unknown>
  r.statusCode = 200
  r.setHeader = (name: string, value: string) => { sent[name.toLowerCase()] = value; return res }
  r.getHeader = (name: string) => sent[name.toLowerCase()]
  r.status = (s: number) => { r.statusCode = s; return res }
  r.json = (b: Record<string, unknown>) => { json = b; return res }
  const headers: Record<string, string> = opts.caller ? { 'x-walnut-caller-sid': opts.caller } : {}
  const req = { method: 'POST', originalUrl: URL, url: URL, path: URL, query: {}, headers, body: opts.body ?? { action: 'text', tab: 1423045564 }, socket: { remoteAddress: '127.0.0.1' } } as unknown as Request
  r.req = req
  requestLogger(req, res, () => {})
  sendBrowserRefusal(res, { status, message: opts.message ?? UNREACHED, code: opts.code ?? 'page_not_ready', extra: {} })
  res.emit('finish')
  const mine = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith(`POST ${URL} `)).length
  const out = { warn: mine(warn.mock.calls), info: mine(info.mock.calls), body: json }
  vi.restoreAllMocks()
  return out
}

beforeEach(() => resetFinalAnswersForTest())
afterEach(() => { resetFinalAnswersForTest(); vi.restoreAllMocks() })

describe('a browser step refused the same way again', () => {
  it('the first refusal is a warn line, each repeat of it is info and counts the ones before', () => {
    const first = fire()
    expect(first).toMatchObject({ warn: 1, info: 0 })
    expect(first.body.repeats).toBeUndefined()
    expect(first.body).toMatchObject({ code: 'page_not_ready', error: UNREACHED })
    for (let i = 1; i <= 33; i++) {
      const again = fire()
      expect(again).toMatchObject({ warn: 0, info: 1 })
      expect(again.body.repeats).toBe(i)
    }
  })

  it('another tab, action, caller or answer is its own signal', () => {
    expect(fire()).toMatchObject({ warn: 1 })
    expect(fire({ body: { action: 'text', tab: 7 } })).toMatchObject({ warn: 1 })
    expect(fire({ body: { action: 'snapshot', tab: 1423045564 } })).toMatchObject({ warn: 1 })
    expect(fire({ caller: 'session-b' })).toMatchObject({ warn: 1 })
    expect(fire({ code: 'dialog_open', message: 'A dialog is open on the page.' })).toMatchObject({ warn: 1 })
    expect(fire({ message: 'The page did not answer this step in time.' })).toMatchObject({ warn: 1 })
    expect(fire({ status: 403, code: 'not_your_tab', message: 'That tab was closed.' })).toMatchObject({ warn: 1 })
  })

  it('a 5xx is never quieted', () => {
    expect(fire({ status: 503, code: 'browser_timeout' })).toMatchObject({ warn: 1, info: 0 })
    const again = fire({ status: 503, code: 'browser_timeout' })
    expect(again).toMatchObject({ warn: 1, info: 0 })
    expect(again.body.repeats).toBeUndefined()
  })
})

describe('the class: every browser refusal goes through sendBrowserAnswer', () => {
  function tsFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : []
    })
  }
  const root = path.resolve(__dirname, '../../src/web')
  // A response sent with a status that is not a literal 2xx, or a refusal sent the vault's way.
  const SEND = /\.status\((?!\s*2\d\d\s*\))|sendVaultRefusal\(/

  it('no file under src/web answers a BrowserError by itself (the catch line and the three after it)', () => {
    const offenders: string[] = []
    for (const f of tsFiles(root)) {
      const lines = fs.readFileSync(f, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/instanceof\s+(h\.)?BrowserError/.test(line)) return
        for (const [j, l] of lines.slice(i, i + 4).entries()) {
          if (SEND.test(l.replace(/err\.status\s*[<>=!]/g, '')) && !/sendBrowser(Answer|Refusal)\(/.test(l)) offenders.push(`${path.relative(root, f)}:${i + j + 1}: ${l.trim().slice(0, 160)}`)
        }
      })
    }
    expect(offenders, 'answer a BrowserError with sendBrowserRefusal (src/web/routes/browser-refusal.ts)').toEqual([])
  })

  it('no browser route sends a status it was handed (a gate\'s refusal) by itself', () => {
    const offenders: string[] = []
    for (const f of tsFiles(path.join(root, 'routes')).filter((x) => path.basename(x).startsWith('browser'))) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        if (/res\.status\(\s*[A-Za-z_$][\w$.]*\s*\)/.test(l)) offenders.push(`${path.relative(root, f)}:${i + 1}: ${l.trim().slice(0, 160)}`)
      })
    }
    expect(offenders, 'send it with sendBrowserAnswer (src/web/routes/browser-refusal.ts)').toEqual([])
  })

  it('browser-v1 run() answers with sendBrowserRefusal, and the Browser view uses that run()', () => {
    const v1 = fs.readFileSync(path.resolve(__dirname, '../../src/web/routes/browser-v1.ts'), 'utf8')
    expect(v1).toMatch(/if \(err instanceof BrowserError\) \{ sendBrowserRefusal\(res, err\); return \}/)
    expect(v1).toMatch(/mountBrowserView\(browserV1Router, \{[^}]*\brun\b/)
  })
})
