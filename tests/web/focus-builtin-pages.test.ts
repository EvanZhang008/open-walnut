/**
 * Mail, Calendar and Drawing in a focus space they start fresh in: the space has a view and
 * conversations of its own, Main's comes back as it was left, and what is one copy everywhere (a
 * draft, a drawing's file) is saved or followed for every space.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ snap: { loaded: true, spaces: [], active: null, apps: [] } as unknown }))
vi.mock('@/focus-spaces/focus-store', () => ({ focusSnapshot: () => h.snap, onFocusChange: () => () => undefined }))

import { appIdOfPath, appKeyPrefix, focusIdOf } from '../../web/src/focus-spaces/app-space.js'
import { goToMailSpace, openMailDeepLink, openMailMessage } from '../../web/src/apps/mail/mail-actions.js'
import { mailLinkFollowed, mailLinkKey, mailSpace, mailStorage } from '../../web/src/apps/mail/mail-space.js'
import { __resetMailStore, getMailSnapshot, patch } from '../../web/src/apps/mail/mail-store.js'
import { openMailComposer, setMailComposerFields } from '../../web/src/apps/mail/compose/compose-actions.js'
import { flushMailComposerSave } from '../../web/src/apps/mail/compose/compose-autosave.js'
import { sendMailNow } from '../../web/src/apps/mail/compose/compose-send.js'
import { chipsFrom } from '../../web/src/apps/mail/compose/mail-address.js'
import { DRAWING_ASSISTANT_AGENT, drawingAssistantKey, followDrawingRename } from '../../web/src/components/drawing/drawing-assistant-context.js'
import { readAskSession, writeAskSession } from '../../web/src/components/chat/ask-object-session.js'

const kept = new Map<string, string>()
const storage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => { kept.set(k, v) },
  removeItem: (k: string) => { kept.delete(k) },
}
const S = 'ws.fs-0a1b2c3d.'
const apps = [{ pluginId: 'mail', name: 'Mail', declared: 'scoped' }, { pluginId: 'walnut-drawing', name: 'Drawing', declared: 'scoped' }]
const spaces = [{ id: 'fs-0a1b2c3d', name: 'prep', projects: ['Work'], tasks: [], createdAt: '', updatedAt: '' }]
const active = { spaceId: 'fs-0a1b2c3d', name: 'prep', scope: { projects: ['Work'] }, since: 1, by: 'person' }

const ME = 'fx:me@example.invalid'
let saves: Array<{ method: string; url: string; body: Record<string, unknown> }> = []
/** The one draft, as the server holds it. */
let row: Record<string, unknown> = {}
let refuse = false
let gone = false
let gate: Promise<void> | null = null

/** The next request waits for `answer()`. */
function held(): { answer(): void } {
  let answer!: () => void
  gate = new Promise((r) => { answer = r })
  return { answer }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  kept.clear()
  saves = []
  h.snap = { loaded: true, spaces, active: null, apps }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  row = { draftId: 'dr-1', accountId: ME, to: [], cc: [], bcc: [], subject: '', bodyMarkdown: '', revision: 0, state: 'composing', origin: 'console', createdAt: 1, updatedAt: 1 }
  refuse = false
  gone = false
  gate = null
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    if (method !== 'GET') saves.push({ method, url, body })
    const wait = gate
    gate = null
    await wait
    if (refuse) throw new Error('the network is gone')
    if (url.includes('/messages/')) return json({ message: { accountId: ME, messageId: 'INBOX:1', mailboxId: 'INBOX', subject: 'Hello', from: {}, to: [], flags: ['\\Seen'], date: 1 }, body: { text: 'Hi' } })
    if (gone) return json({ error: 'no such draft' }, 404)
    if (url.endsWith('/send')) row = { ...row, state: 'sending' }
    else if (method !== 'GET') row = { ...row, ...body, accountId: ME, revision: Number(row.revision) + 1 }
    return json({ draft: row, drafts: [row] })
  }))
  __resetMailStore()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('built-in pages in a focus space', () => {
  it('Mail and Calendar go by their plugin, as a plugin app does; Tasks and Notes are Main everywhere', () => {
    expect(appIdOfPath('/mail/x')).toBe('mail')
    expect(appIdOfPath('/calendar')).toBe('calendar')
    expect(appIdOfPath('/notes')).toBeNull()
    expect(focusIdOf({ id: 'mail', kind: 'core' })).toBe('mail')
    expect(focusIdOf({ id: 'notes', kind: 'core' })).toBeNull()
    expect(focusIdOf({ id: 'walnut-drawing~main', kind: 'plugin', pluginId: 'walnut-drawing' })).toBe('walnut-drawing')
    // Calendar is there with no plugin of its own to declare it.
    h.snap = { loaded: true, spaces, active, apps: [] }
    expect([appKeyPrefix('mail'), appKeyPrefix('calendar')]).toEqual([S, S])
    h.snap = { loaded: true, spaces, active: { ...active, apps: { mail: 'inherit' } }, apps: [] }
    expect(appKeyPrefix('mail')).toBe('')
  })

  it("Mail opens a space empty, and Main's folder and search are there on the way back", async () => {
    const selected = { accountId: 'fx:me@example.invalid', mailbox: 'INBOX' }
    patch({ selected } as never)
    mailStorage.setItem('k', 'main')
    await goToMailSpace(S)
    expect(mailSpace()).toBe(S)
    expect(getMailSnapshot().selected).toBeNull()
    expect(mailStorage.getItem('k')).toBeNull()
    mailStorage.setItem('k', 'space')
    await goToMailSpace('')
    expect(getMailSnapshot().selected).toEqual(selected)
    expect(kept.get('k')).toBe('main')
    expect(kept.get(`k:${S}`)).toBe('space')
  })

  it('a mail being written is saved before the space changes, and is open again in the space it was written in', async () => {
    void openMailComposer(ME)
    setMailComposerFields({ body: 'half a sentence' })
    await goToMailSpace(S)
    expect(saves.map((s) => s.body.bodyMarkdown)).toEqual(['half a sentence'])
    expect(getMailSnapshot().composer).toBeNull()
    await goToMailSpace('')
    expect(getMailSnapshot().composer?.fields.body).toBe('half a sentence')
  })

  it('a slow save lands in its own mail, one draft of it, however long it takes', async () => {
    const save = held()
    void openMailComposer(ME)
    setMailComposerFields({ body: 'slow' })
    const moving = goToMailSpace(S)
    await vi.waitFor(() => expect(saves).toHaveLength(1))
    expect(mailSpace()).toBe('')
    save.answer()
    await moving
    await goToMailSpace('')
    expect(getMailSnapshot().composer).toMatchObject({ draftId: 'dr-1', save: 'saved' })
    setMailComposerFields({ body: 'slow, and more' })
    await goToMailSpace(S)
    expect(saves.map((s) => s.method)).toEqual(['POST', 'PATCH'])
  })

  it('a mail that could not be saved comes back as typed, and is saved then', async () => {
    void openMailComposer(ME)
    setMailComposerFields({ body: 'typed on a train' })
    refuse = true
    await goToMailSpace(S)
    refuse = false
    expect(getMailSnapshot().composer).toBeNull()
    await goToMailSpace('')
    expect(getMailSnapshot().composer?.fields.body).toBe('typed on a train')
    saves = []
    await flushMailComposerSave()
    expect(saves.map((s) => s.body.bodyMarkdown)).toEqual(['typed on a train'])
  })

  it('a send that has left is answered in the mail it is for before the space changes', async () => {
    void openMailComposer(ME)
    setMailComposerFields({ body: 'please send', to: chipsFrom('a@example.invalid') })
    await flushMailComposerSave()
    const send = held()
    void sendMailNow()
    const moving = goToMailSpace(S)
    await vi.waitFor(() => expect(saves.at(-1)?.url).toContain('/send'))
    expect(mailSpace()).toBe('')
    send.answer()
    await moving
    expect(getMailSnapshot().composer).toBeNull()
    await goToMailSpace('')
    expect(getMailSnapshot().composer).toMatchObject({ draftId: 'dr-1', busy: false, mode: 'status' })
  })

  it('a draft written on in the space is read again back in Main, and one that is gone is not opened', async () => {
    void openMailComposer(ME)
    setMailComposerFields({ body: 'first' })
    await goToMailSpace(S)
    row = { ...row, bodyMarkdown: 'first, and two more paragraphs', revision: 9 }
    await goToMailSpace('')
    expect(getMailSnapshot().composer?.fields.body).toBe('first, and two more paragraphs')
    await goToMailSpace(S)
    gone = true
    await goToMailSpace('')
    expect(getMailSnapshot().composer).toBeNull()
  })

  it('a mail still being read opens where it was asked for, not where the person went', async () => {
    const read = held()
    const opening = openMailMessage(ME, 'INBOX:1')
    await goToMailSpace(S)
    read.answer()
    await opening
    expect(getMailSnapshot().open).toBeNull()
    await goToMailSpace('')
    await vi.waitFor(() => expect(getMailSnapshot().open).toMatchObject({ messageId: 'INBOX:1', loading: false }))
  })

  it('a link still being followed changes neither the mail nor the folder of the space', async () => {
    const read = held()
    const following = openMailDeepLink(ME, 'INBOX:1')
    await goToMailSpace(S)
    read.answer()
    await following
    expect(getMailSnapshot()).toMatchObject({ open: null, selected: null })
    await goToMailSpace('')
    expect(mailLinkFollowed(), 'cut off by the move: it is still to follow').toBe('')
  })

  it('a link followed to its end stays followed in its own space only', async () => {
    const read = held()
    const following = openMailDeepLink(ME, 'INBOX:1')
    read.answer()
    await following
    const key = mailLinkKey(ME, 'INBOX:1', true)
    expect(mailLinkFollowed()).toBe(key)
    await goToMailSpace(S)
    expect(mailLinkFollowed()).toBe('')
    await goToMailSpace('')
    expect(mailLinkFollowed()).toBe(key)
  })
})

describe("a drawing's assistant in a focus space", () => {
  const scope = (path: string, space = '') => ({ agentId: DRAWING_ASSISTANT_AGENT, key: drawingAssistantKey(path, space) })
  const rec = (n: number) => ({ taskId: `t${n}`, sessionId: `s${n}`, asked: [], at: Date.now() })

  it("is the space's own conversation, and a renamed drawing takes every space's along", () => {
    writeAskSession(scope('a'), rec(1))
    expect(readAskSession(scope('a', S))).toBeNull()
    writeAskSession(scope('a', S), rec(2))
    followDrawingRename('a', 'b')
    expect(readAskSession(scope('b', S))?.taskId).toBe('t2')
    expect(readAskSession(scope('b'))?.taskId).toBe('t1')
    expect(readAskSession(scope('a'))).toBeNull()
  })
})
