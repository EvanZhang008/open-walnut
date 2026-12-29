/**
 * Mail, Calendar and Drawing in a focus space they start fresh in: the space has a view and
 * conversations of its own, Main's comes back as it was left, and what is one copy everywhere (a
 * draft, a drawing's file) is saved or followed for every space.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ snap: { loaded: true, spaces: [], active: null, apps: [] } as unknown }))
vi.mock('@/focus-spaces/focus-store', () => ({ focusSnapshot: () => h.snap, onFocusChange: () => () => undefined }))

import { appIdOfPath, appKeyPrefix, focusIdOf } from '../../web/src/focus-spaces/app-space.js'
import { goToMailSpace } from '../../web/src/apps/mail/mail-actions.js'
import { mailSpace, mailStorage } from '../../web/src/apps/mail/mail-space.js'
import { __resetMailStore, getMailSnapshot, patch } from '../../web/src/apps/mail/mail-store.js'
import { openMailComposer, setMailComposerFields } from '../../web/src/apps/mail/compose/compose-actions.js'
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

let saves: Array<{ method: string; body: Record<string, unknown> }> = []

beforeEach(() => {
  kept.clear()
  saves = []
  h.snap = { loaded: true, spaces, active: null, apps }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    if (init?.method && init.method !== 'GET') saves.push({ method: init.method, body })
    const draft = { draftId: 'dr-1', to: [], cc: [], bcc: [], subject: '', bodyMarkdown: '', revision: saves.length, state: 'composing', origin: 'console', createdAt: 1, updatedAt: 1, ...body, accountId: 'fx:me@example.invalid' }
    return new Response(JSON.stringify({ draft }), { status: 200, headers: { 'Content-Type': 'application/json' } })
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
    h.snap = { loaded: true, spaces, active, apps }
    expect(appKeyPrefix('mail')).toBe(S)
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
    expect(kept.get(`${S}k`)).toBe('space')
  })

  it('a mail being written is saved before the space changes, and is open again in the space it was written in', async () => {
    openMailComposer('fx:me@example.invalid')
    setMailComposerFields({ body: 'half a sentence' })
    await goToMailSpace(S)
    expect(saves.map((s) => s.body.bodyMarkdown)).toEqual(['half a sentence'])
    expect(getMailSnapshot().composer).toBeNull()
    await goToMailSpace('')
    expect(getMailSnapshot().composer?.fields.body).toBe('half a sentence')
  })
})

describe("a drawing's assistant in a focus space", () => {
  const scope = (path: string, space?: string) => ({ agentId: DRAWING_ASSISTANT_AGENT, key: drawingAssistantKey(path, space) })
  const rec = (n: number) => ({ taskId: `t${n}`, sessionId: `s${n}`, asked: [], at: Date.now() })

  it("is the space's own conversation, and a renamed drawing takes every space's along", () => {
    expect(drawingAssistantKey('a')).toBe('drawing:a')
    writeAskSession(scope('a'), rec(1))
    h.snap = { loaded: true, spaces, active, apps }
    expect(readAskSession(scope('a'))).toBeNull()
    writeAskSession(scope('a'), rec(2))
    followDrawingRename('a', 'b')
    expect(readAskSession(scope('b'))?.taskId).toBe('t2')
    expect(readAskSession(scope('b', ''))?.taskId).toBe('t1')
    expect(readAskSession(scope('a', ''))).toBeNull()
  })
})
