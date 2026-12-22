/**
 * A popped-out chat's window is named by its session, as the label store names it, and keeps
 * that name true.
 *
 * The pop-out fetched its session's record once and set `document.title` from it there and then
 * (web/src/popout/PopoutSession.tsx). A lead's session is named by its task, and in a pop-out the
 * record often comes before the task list: the title stayed the record's own until the window was
 * opened again, and a rename never reached it. The name was read outside any label reader, so
 * nothing told the window (tests/web/entity-label-read-scope-guard.test.ts listed it).
 *
 * The title is now a part of its own that draws nothing (PopoutSessionTitle), with a label reader.
 * Held here with the app's own PopoutSession mounted by real React, its chat panel replaced by one
 * that counts its draws: the task list comes after the record, the task is renamed, and each time
 * the title is the new name and the panel has not drawn. The desktop app's window takes its title
 * from `document.title` (desktop/main.swift observes the web view's title); that side is not run here.
 *
 * A session with no task is named by its own title, and that one went stale another way: the
 * record this window fetched once kept its old title, and the record's title won over the one the
 * label store was told since (review of the range, finding 1). The store's title is the one
 * shown now (sessionRecordTitle). A rename reaches the store by two ways, held with the app's own
 * code in tests/web/api/session-title-told.test.ts: the header's rename in this window tells it
 * at once, and a rename made in another window comes with the panel's next read of the record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({
  panelDraws: 0,
  record: null as null | Record<string, unknown>,
  fetched: [] as string[],
}))
const passes = vi.hoisted(() => ({ through: ({ children }: { children?: unknown }) => children ?? null, nothing: () => null }))

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/api/sessions', () => ({
  fetchSession: async (id: string) => { page.fetched.push(id); return page.record },
  forkSessionInWalnut: async () => ({ sessionId: '' }),
}))
// The chat panel, as a part that counts each time it is drawn.
vi.mock('@/components/sessions/SessionPanel', () => ({ SessionPanel: () => { page.panelDraws++; return null } }))
vi.mock('@/components/sessions/DraftSessionPanel', () => ({ DraftSessionPanel: passes.nothing }))
vi.mock('@/components/sessions/draft-column', () => ({ draftComposerKey: (id: string) => id }))
vi.mock('@/utils/drafts', () => ({ discardDraft: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ TasksProvider: passes.through }))
vi.mock('@/contexts/notifications', () => ({ NotificationProvider: passes.through, useNotificationActions: () => ({ notify: () => {} }) }))
vi.mock('@/contexts/FocusBarContext', () => ({ FocusBarProvider: passes.through }))
vi.mock('@/components/common/NotificationToaster', () => ({ NotificationToaster: passes.nothing }))
vi.mock('@/components/common/OperationErrorBridge', () => ({ OperationErrorBridge: passes.nothing }))
vi.mock('@/components/transfer/TransferDialogHost', () => ({ TransferDialogHost: passes.nothing }))
vi.mock('@/components/common/KeptBox', () => ({ keptChatKey: (_kept: unknown, id: string) => id, useKeptChatScrollers: () => null }))
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/useFullscreen', () => ({ yieldFullscreen: () => {} }))
vi.mock('@/hooks/useProjectRegistry', () => ({ useProjectRegistry: () => ({ isKnownProject: () => true }) }))
vi.mock('@/popout/openPopout', () => ({ openPopout: () => {}, openTaskInApp: () => {}, popoutPath: () => '/' }))

import { installPanelDom } from './helpers/panel-dom'

installPanelDom()
const { act, createElement } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const labels = await import('@/stores/entity-label-store')
const { PopoutSession } = await import('@/popout/PopoutSession')

type Root = ReturnType<typeof createRoot>

const SID = 'sess-garden-lead'
const LEAD = 'garden00-0a00'
const lead = (title: string) => ({ id: LEAD, title, org_role: 'lead', session_ids: [SID] })

let host: HTMLElement
let root: Root | null = null

/** The window opened on a session, its record fetched and taken. */
async function open(id: string): Promise<void> {
  await act(async () => { root!.render(createElement(MemoryRouter, { initialEntries: [`/popout/session?id=${id}`] }, createElement(PopoutSession))) })
  await act(async () => { await Promise.resolve() })
}

beforeEach(() => {
  labels.resetEntityLabelsForTesting()
  page.panelDraws = 0
  page.fetched.length = 0
  page.record = { claudeSessionId: SID, title: 'Morning round', taskId: LEAD }
  // The title as a plain value: what the page set it to, whatever the DOM under the test makes of a title.
  Object.defineProperty(document, 'title', { value: 'Walnut', writable: true, configurable: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  labels.resetEntityLabelsForTesting()
  document.body.innerHTML = ''
})

describe('a popped-out chat\'s window title is its session\'s name, and stays so', () => {
  it('the task list comes after the session\'s record: the title becomes the lead task\'s name, and the panel does not draw', async () => {
    await open(SID)
    expect(page.fetched).toEqual([SID])
    // No task yet: the record's own title.
    expect(document.title).toBe('Morning round · Walnut')
    const drawn = page.panelDraws
    expect(drawn).toBeGreaterThan(0)

    await act(async () => { labels.syncTasks([lead('Garden lead')]) })
    expect(document.title).toBe('Garden VP · Walnut')
    expect(page.panelDraws, 'the chat panel\'s draws').toBe(drawn)
  })

  it('the lead task is renamed: the title follows, and the panel does not draw', async () => {
    labels.syncTasks([lead('Garden lead')])
    await open(SID)
    expect(document.title).toBe('Garden VP · Walnut')
    const drawn = page.panelDraws

    await act(async () => { labels.syncTasks([lead('Orchard lead')]) })
    expect(document.title).toBe('Orchard VP · Walnut')
    expect(page.panelDraws, 'the chat panel\'s draws').toBe(drawn)
  })

  it('a session with no task is renamed, here or in another window: the title follows, and the panel does not draw', async () => {
    page.record = { claudeSessionId: SID, title: 'Morning round' }
    // The read of the record tells the store its title (the app's fetchSession; this file's stand-in does not).
    labels.registerSessionTitle(SID, 'Morning round')
    await open(SID)
    expect(document.title).toBe('Morning round \u00b7 Walnut')
    const drawn = page.panelDraws

    // Renamed in this window's header: the store is told before the server answers.
    await act(async () => { labels.registerSessionTitle(SID, 'Evening round') })
    expect(document.title).toBe('Evening round \u00b7 Walnut')
    // Renamed in another window: the panel's next read of the record tells the store. The record
    // the title's own part fetched when the window opened still says "Morning round".
    await act(async () => { labels.registerSessionTitle(SID, 'Night round') })
    expect(document.title).toBe('Night round \u00b7 Walnut')
    expect(page.fetched, 'the title asks for the record once').toEqual([SID])
    expect(page.panelDraws, 'the chat panel\'s draws').toBe(drawn)
  })

  it('a session with no task keeps its own title, and one the server does not know reads "Session"', async () => {
    page.record = { claudeSessionId: SID, title: 'Morning round' }
    await open(SID)
    expect(document.title).toBe('Morning round · Walnut')
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    page.record = null
    await open('sess-unknown')
    expect(document.title).toBe('Session · Walnut')
  })
})
