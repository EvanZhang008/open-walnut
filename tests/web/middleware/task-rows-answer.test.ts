/**
 * A list of whole tasks leaves in pieces (src/web/middleware/task-rows-answer.ts), and everything that
 * changes an answer on its way out still sees it: writing the pieces from the route would send an agent the
 * words of a task kept private, and leave a replica's own edits out.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import compression from 'compression'
import express, { type RequestHandler } from 'express'
import request from 'supertest'
import { PIECES_OVER_ROWS, namedFields, taskRowsAnswer, taskRowsExit } from '../../../src/web/middleware/task-rows-answer.js'

const N = PIECES_OVER_ROWS * 3
const rows = Array.from({ length: N }, (_, i) => ({ id: `t${i}`, title: `Fern ${i} \u6d47\u82b1`, none: undefined, words: 'soil '.repeat(300) }))

function app(opts: { before?: RequestHandler[]; fields?: string; ended?: (how: string) => void } = {}) {
  const a = express()
  a.use(taskRowsExit)
  for (const m of opts.before ?? []) a.use(m)
  a.get('/rows', (_req, res) => {
    for (const ev of ['finish', 'close'] as const) res.once(ev, () => opts.ended?.(ev))
    taskRowsAnswer(res, namedFields(opts.fields))
    res.json({ tasks: rows, total: N, truncated: false })
  })
  return a
}
/** A later middleware that cuts an answer, as the exit for private threads does. */
const cut: RequestHandler = (_req, res, next) => {
  const json = res.json.bind(res)
  res.json = ((b: { tasks: Array<Record<string, unknown>> }) => json({ ...b, tasks: b.tasks.map(({ words: _w, ...r }) => ({ ...r, sawWords: typeof _w === 'string', kept_private: 'left out: private' })) })) as never
  next()
}

describe('a long list of whole tasks', () => {
  it('is the same bytes in pieces as in one', async () => {
    const res = await request(app()).get('/rows').buffer(true).parse((r, done) => { const b: Buffer[] = []; r.on('data', (d: Buffer) => b.push(d)); r.on('end', () => done(null, Buffer.concat(b).toString())) })
    expect(res.headers['content-length']).toBeUndefined()
    expect(res.body === JSON.stringify({ tasks: rows, total: N, truncated: false })).toBe(true)
  })

  it('what changes an answer on its way out changes these rows too, and sees each whole when fewer fields leave', async () => {
    const all = await request(app({ before: [cut] })).get('/rows')
    expect(all.body.tasks).toHaveLength(N)
    expect(all.body.tasks.some((t: object) => 'words' in t)).toBe(false)
    const some = await request(app({ before: [cut], fields: 'title,sawWords' })).get('/rows')
    expect(some.body.tasks.at(-1)).toEqual({ id: `t${N - 1}`, title: `Fern ${N - 1} \u6d47\u82b1`, sawWords: true, kept_private: 'left out: private' })
  })

  it('through compression it leaves no listener behind per piece', async () => {
    const warned: string[] = []
    const onWarn = (w: Error) => warned.push(w.message)
    process.on('warning', onWarn)
    try {
      const res = await request(app({ before: [compression() as unknown as RequestHandler] })).get('/rows').set('Accept-Encoding', 'gzip')
      expect(res.body.tasks).toHaveLength(N)
      await new Promise((r) => setImmediate(r))
    } finally { process.off('warning', onWarn) }
    expect(warned.filter((w) => w.includes('listeners'))).toEqual([])
  })

  it('a client that goes away ends it', async () => {
    let end!: (how: string) => void
    const ended = new Promise<string>((r) => { end = r })
    const server = app({ ended: (how) => end(how) }).listen(0)
    try {
      const req = http.get({ port: (server.address() as AddressInfo).port, path: '/rows' }, (r) => { r.once('data', () => req.destroy()) })
      req.on('error', () => {})
      expect(['close', 'finish']).toContain(await ended)
    } finally { await new Promise((r) => server.close(r)) }
  })

  it('the server mounts it before everything that changes an answer', () => {
    const server = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/web/server.ts'), 'utf8')
    const at = server.indexOf("./middleware/task-rows-answer.js')).taskRowsExit")
    expect(at).toBeGreaterThan(0)
    for (const later of ['leader-words-answers.js', "middleware/kept-exit.js')).keptExit", 'away-reads']) {
      const i = server.indexOf(later, at)
      expect(i, later).toBeGreaterThan(at)
    }
    expect(server.slice(0, at)).not.toMatch(/app\.use\(\(await import\('[^']*(leader-words-answers|kept-exit)/)
  })
})
