import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from '@playwright/test'
import { dropFakes } from './route-teardown'

/**
 * A test's fakes end, and no write of its page reaches the server behind them: not one the fake was
 * still holding, not one sent while the fakes go, not one sent after. Every spec of a shard shares
 * one server, so a write that gets through changes what a later test starts from.
 */
let server: Server
let base = ''
const writes: string[] = []
const reads: string[] = []

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const line = `${req.method} ${req.url}`
    if (req.url?.startsWith('/api/')) (req.method === 'GET' ? reads : writes).push(line)
    req.resume()
    res.setHeader('content-type', req.url?.startsWith('/api/') ? 'application/json' : 'text/html')
    res.end(req.url?.startsWith('/api/') ? '{"from":"server"}' : '<!doctype html><title>page</title>')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
test.afterAll(() => { server.closeAllConnections(); server.close() })

test('no write of the page reaches the server as its fakes go, and its reads do', async ({ page }) => {
  let held = 0
  // A fake that never answers: what the page saves stays held until the fakes go.
  await page.route('**/api/config', () => { held++ })
  await page.goto(base)
  await page.evaluate(() => {
    const w = window as unknown as { __go: boolean; __sent: number; __done: number }
    w.__go = true; w.__sent = 0; w.__done = 0
    const save = async () => {
      w.__sent++
      await fetch('/api/config', { method: 'PUT', body: '{}' }).then(() => { w.__done++ }, () => {})
    }
    for (let i = 0; i < 3; i++) void save()
    // And a page that goes on saving all the while.
    const on = () => { if (!w.__go) return; void fetch('/api/other', { method: 'POST', body: '{}' }).then(() => { w.__done++ }, () => {}); w.__sent++; setTimeout(on, 1) }
    ;(window as unknown as { __on: () => void }).__on = on
  })
  await expect.poll(() => held, { message: 'saves the fake holds' }).toBe(3)
  await page.route('**/api/other', (route) => route.fulfill({ json: {} }))
  await page.evaluate(() => (window as unknown as { __on: () => void }).__on())
  await expect.poll(() => page.evaluate(() => (window as unknown as { __done: number }).__done)).toBeGreaterThan(5)

  await dropFakes(page)

  const sent = await page.evaluate(() => (window as unknown as { __sent: number }).__sent)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __sent: number }).__sent), { message: 'the page went on saving' }).toBeGreaterThan(sent + 20)
  // A read goes through, so a write sent before it would have arrived too.
  expect(await page.evaluate(() => fetch('/api/config').then((r) => r.json()))).toEqual({ from: 'server' })
  await page.evaluate(() => { (window as unknown as { __go: boolean }).__go = false })
  expect(reads).toEqual(['GET /api/config'])
  expect(writes, 'writes that reached the server').toEqual([])
})
