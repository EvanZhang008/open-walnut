/**
 * Saved messages (Save for later): the store and its /api/v1 routes (core/sessions/saved-messages.ts,
 * web/routes/session-saved-v1.ts). A saved message is never sent by itself; a send claims the
 * version the person saw, so a stale or doubly sent one is refused.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionSavedV1Router } from '../../../src/web/routes/session-saved-v1.js'
import {
  addSaved, claimSaved, editSaved, listSaved, moveSaved, removeSaved, restoreSaved, settleSentSaved, SAVED_MESSAGES_FILE,
  CLAIM_TTL_MS, MAX_SAVED_PER_SESSION,
} from '../../../src/core/sessions/saved-messages.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'

function app() {
  const a = express()
  a.use(express.json())
  a.use('/api/v1', sessionSavedV1Router)
  return a
}

const SID = 'sess-abc'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => {
  vi.useRealTimers()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('saved messages routes', () => {
  it('saves, lists in order, edits by version and deletes; the file holds what the routes said', async () => {
    const a = app()
    const one = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: "let's recap for the interview," }).expect(201)
    const two = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: 'and the payments part too' }).expect(201)
    const list = await request(a).get(`/api/v1/sessions/${SID}/saved`).expect(200)
    expect(list.body.items.map((i: { text: string }) => i.text)).toEqual(["let's recap for the interview,", 'and the payments part too'])

    const edited = await request(a).patch(`/api/v1/sessions/${SID}/saved/${one.body.item.id}`).send({ text: 'recap first', version: 1 }).expect(200)
    expect(edited.body.item).toMatchObject({ text: 'recap first', version: 2 })
    // The old version is refused, with the newer one in the answer.
    const stale = await request(a).patch(`/api/v1/sessions/${SID}/saved/${one.body.item.id}`).send({ text: 'older edit', version: 1 }).expect(409)
    expect(stale.body.error.code).toBe('changed')
    expect(stale.body.item.text).toBe('recap first')

    await request(a).delete(`/api/v1/sessions/${SID}/saved/${two.body.item.id}`).expect(200)
    const disk = JSON.parse(await fs.readFile(SAVED_MESSAGES_FILE(), 'utf8'))
    expect(disk.sessions[SID].map((m: { text: string }) => m.text)).toEqual(['recap first'])
  })

  it('refuses nothing to save, a bad session id and a picture that is not an upload', async () => {
    const a = app()
    await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: '   ' }).expect(400)
    await request(a).post('/api/v1/sessions/bad%20id/saved').send({ text: 'x' }).expect(400)
    await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: '', images: [{ url: 'data:image/png;base64,AAAA' }] }).expect(400)
    const pic = await request(a).post(`/api/v1/sessions/${SID}/saved`)
      .send({ text: '', images: [{ url: '/api/images/abc.png', mediaType: 'image/png', name: 'a.png' }] }).expect(201)
    expect(pic.body.item.images).toEqual([{ url: '/api/images/abc.png', mediaType: 'image/png', name: 'a.png' }])
  })

  it('a retried save with the same clientId answers the same message, not a second one', async () => {
    const a = app()
    const first = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: 'x', clientId: 'client-0001' }).expect(201)
    const again = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: 'x', clientId: 'client-0001' }).expect(201)
    expect(again.body.item.id).toBe(first.body.item.id)
    expect(await listSaved(SID)).toHaveLength(1)
  })

  it('Unicode text is kept as typed', async () => {
    const text = '中文输入 \u{1F600} café'
    await request(app()).post(`/api/v1/sessions/${SID}/saved`).send({ text }).expect(201)
    expect((await listSaved(SID))[0].text).toBe(text)
  })
})

describe('sending a saved message', () => {
  it('a claim holds one version for one device; a second device is refused; the sent one is removed for good', async () => {
    const a = app()
    const { body: { item } } = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: 'ask later' }).expect(201)
    await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/claim`).send({ version: 1, token: 'token-aaaa' }).expect(200)
    const other = await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/claim`).send({ version: 1, token: 'token-bbbb' }).expect(409)
    expect(other.body.error.code).toBe('sending')
    // While it is being sent it cannot be edited or deleted without its token.
    expect((await request(a).patch(`/api/v1/sessions/${SID}/saved/${item.id}`).send({ text: 'x', version: 1 })).status).toBe(409)
    expect((await request(a).delete(`/api/v1/sessions/${SID}/saved/${item.id}`)).status).toBe(409)
    expect((await listSaved(SID))[0].sending).toBe(true)
    // The send was accepted: removed with the token, and it cannot be put back.
    await request(a).delete(`/api/v1/sessions/${SID}/saved/${item.id}?token=token-aaaa`).expect(200)
    expect(await listSaved(SID)).toEqual([])
    await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/restore`).expect(409)
  })

  it('a claim of an older version is refused with the newer one', async () => {
    const r = await addSaved(SID, { text: 'v1' })
    if (!r.ok) throw new Error('save failed')
    await request(app()).patch(`/api/v1/sessions/${SID}/saved/${r.item.id}`).send({ text: 'v2', version: 1 }).expect(200)
    const c = await claimSaved(SID, r.item.id, { version: 1, token: 'token-aaaa' })
    expect(c).toMatchObject({ ok: false, outcome: 'changed', item: { text: 'v2', version: 2 } })
  })

  it('a refused send releases it: saved again, sendable again', async () => {
    const a = app()
    const { body: { item } } = await request(a).post(`/api/v1/sessions/${SID}/saved`).send({ text: 'x' })
    await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/claim`).send({ version: 1, token: 'token-aaaa' }).expect(200)
    await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/release`).send({ token: 'token-aaaa' }).expect(200)
    expect((await listSaved(SID))[0].sending).toBeUndefined()
    await request(a).post(`/api/v1/sessions/${SID}/saved/${item.id}/claim`).send({ version: 1, token: 'token-bbbb' }).expect(200)
  })

  it('a claim no client settled lapses: the message is saved again', async () => {
    const r = await addSaved(SID, { text: 'x' })
    if (!r.ok) throw new Error('save failed')
    await claimSaved(SID, r.item.id, { version: 1, token: 'token-aaaa' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS + 1000)
    expect((await listSaved(SID))[0].sending).toBeUndefined()
    expect((await claimSaved(SID, r.item.id, { version: 1, token: 'token-bbbb' })).ok).toBe(true)
  })
})

describe('delete, Undo and order', () => {
  it('Undo puts a deleted message back in its own place', async () => {
    const ids: string[] = []
    for (const t of ['one', 'two', 'three']) { const r = await addSaved(SID, { text: t }); if (r.ok) ids.push(r.item.id); await new Promise((res) => setTimeout(res, 2)) }
    await removeSaved(SID, ids[1]!)
    await removeSaved(SID, ids[0]!)
    expect((await restoreSaved(SID, ids[1]!)).ok).toBe(true)
    expect((await restoreSaved(SID, ids[0]!)).ok).toBe(true)
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['one', 'two', 'three'])
  })

  it('a session holds at most MAX_SAVED_PER_SESSION', async () => {
    for (let i = 0; i < MAX_SAVED_PER_SESSION; i++) await addSaved(SID, { text: `m${i}` })
    expect(await addSaved(SID, { text: 'one more' })).toMatchObject({ ok: false, outcome: 'full' })
  })

  it('concurrent saves are all kept (the store is locked)', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => addSaved(SID, { text: `c${i}` })))
    expect(await listSaved(SID)).toHaveLength(12)
  })

  it('a session id that changed takes its saved messages along', async () => {
    await addSaved(SID, { text: 'kept' })
    expect(await moveSaved(SID, 'sess-new')).toBe(1)
    expect(await listSaved(SID)).toEqual([])
    expect((await listSaved('sess-new'))[0].text).toBe('kept')
  })

  it('every change tells the browsers which session changed', async () => {
    const seen: string[] = []
    bus.subscribe('web-ui', (e) => { if (e.name === EventNames.SAVED_MESSAGES_CHANGED) seen.push((e.data as { sessionId: string }).sessionId) })
    try {
      await addSaved(SID, { text: 'x' })
      expect(seen).toEqual([SID])
    } finally { bus.unsubscribe('web-ui') }
  })
})

describe('sent and still saved can never both be true', () => {
  it('the send that carried the claim removes it on the server; another token leaves it', async () => {
    const r = await addSaved(SID, { text: 'go' })
    if (!r.ok) throw new Error('save failed')
    await claimSaved(SID, r.item.id, { version: 1, token: 'token-mine' })
    await settleSentSaved(SID, { id: r.item.id, token: 'token-other' })
    expect(await listSaved(SID)).toHaveLength(1)
    await settleSentSaved(SID, { id: r.item.id, token: 'token-mine' })
    expect(await listSaved(SID)).toEqual([])
    // Nothing to put back: a sent one is gone for good.
    expect((await restoreSaved(SID, r.item.id)).ok).toBe(false)
    // Junk claims are ignored, never thrown.
    await expect(settleSentSaved(SID, { id: 1, token: null })).resolves.toBeUndefined()
    await expect(settleSentSaved('bad sid!', { id: r.item.id, token: 'token-mine' })).resolves.toBeUndefined()
  })

  it('a long send renews its claim: it stays held past the claim time', async () => {
    const r = await addSaved(SID, { text: 'slow' })
    if (!r.ok) throw new Error('save failed')
    await claimSaved(SID, r.item.id, { version: 1, token: 'token-slow' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS - 5_000)
    expect((await claimSaved(SID, r.item.id, { version: 1, token: 'token-slow' })).ok).toBe(true)
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS - 5_000)
    expect((await listSaved(SID))[0].sending).toBe(true)
    expect(await claimSaved(SID, r.item.id, { version: 1, token: 'token-phone' })).toMatchObject({ ok: false, outcome: 'sending' })
  })

  it('an edit after a claim lapsed ends that claim: its late removal cannot take the new words', async () => {
    const r = await addSaved(SID, { text: 'v1' })
    if (!r.ok) throw new Error('save failed')
    await claimSaved(SID, r.item.id, { version: 1, token: 'token-late' })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + CLAIM_TTL_MS + 1000)
    expect((await editSaved(SID, r.item.id, { text: 'v2', version: 1 })).ok).toBe(true)
    expect(await removeSaved(SID, r.item.id, { token: 'token-late' })).toMatchObject({ ok: false })
    await settleSentSaved(SID, { id: r.item.id, token: 'token-late' })
    expect((await listSaved(SID)).map((m) => m.text)).toEqual(['v2'])
  })

  it('an edit must name the version it was made on', async () => {
    const r = await addSaved(SID, { text: 'v1' })
    if (!r.ok) throw new Error('save failed')
    const res = await request(app()).patch(`/api/v1/sessions/${SID}/saved/${r.item.id}`).send({ text: 'no version' }).expect(400)
    expect(res.body.error.code).toBe('bad_request')
    expect((await listSaved(SID))[0].text).toBe('v1')
  })

  it('a delete still offered back follows a session whose id changed', async () => {
    const r = await addSaved(SID, { text: 'undo me' })
    if (!r.ok) throw new Error('save failed')
    await removeSaved(SID, r.item.id)
    await moveSaved(SID, 'sess-moved')
    expect((await restoreSaved('sess-moved', r.item.id)).ok).toBe(true)
    expect((await listSaved('sess-moved')).map((m) => m.text)).toEqual(['undo me'])
  })
})
