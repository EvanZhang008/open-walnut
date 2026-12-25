/**
 * A card drawn outside the Threads list (the top of a chat, an ask card) has no AtWorkProvider above
 * it: its badge reads the live tasks itself, so it agrees with the group the same thread is drawn in
 * (web/src/components/org/at-work-hooks.ts useAtWork). With a provider above, the list's lookup wins
 * and the tasks are not scanned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { setWorkingByTaskRead } from '../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const store = vi.hoisted(() => ({ on: true, tasks: [] as Array<{ id: string; phase: string; user_status?: { state: string } }>, reads: 0 }))
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: () => store.on,
  experimentalOn: () => store.on,
}))
vi.mock('../../web/src/contexts/TasksContext', () => ({
  useTaskListSelect: (select: (l: { tasks: unknown[]; loading: boolean; error: null }) => unknown) => { store.reads++; return select({ tasks: store.tasks, loading: false, error: null }) },
}))

const NOW = Date.parse('2026-12-03T12:00:00.000Z')
// His words are on it: a record with none and no first post is a pointer another thread left, which reads Done (thread-requests.ts isPointerThread).
const handed = { id: 'th-bbbbbbbbbbbb', title: 'Water the beds', state: 'pending', createdAt: new Date(NOW - 9e6).toISOString(), updatedAt: new Date(NOW - 1e6).toISOString(), messages: [{ id: 'tm-bbbbbbbbbbbb', at: new Date(NOW - 9e6).toISOString(), text: 'Please water the beds.', via: 'chat' }], tasks: ['t-1'] } as unknown as OrgThread

async function badgeLabel(provider?: { value: Set<string> | undefined }): Promise<string> {
  const { AtWorkProvider, useAtWork } = await import('../../web/src/components/org/at-work-hooks')
  const { threadBadge } = await import('../../web/src/components/org/thread-badge')
  const Card = () => h('span', null, threadBadge(handed, false, NOW, useAtWork()).label)
  return renderToStaticMarkup(provider ? h(AtWorkProvider, { value: provider.value }, h(Card)) : h(Card))
}

beforeEach(() => { store.on = true; store.reads = 0; store.tasks = [{ id: 't-1', phase: 'IN_PROGRESS', user_status: { state: 'working' } }]; setWorkingByTaskRead(() => store.on) })
afterEach(() => setWorkingByTaskRead(() => false))

describe('the badge of a card drawn with no list above it', () => {
  it('reads the live tasks: WIP while the task works, Snoozed once it parks', async () => {
    expect(await badgeLabel()).toContain('WIP')
    store.tasks = [{ id: 't-1', phase: 'WAITING', user_status: { state: 'waiting' } }]
    expect(await badgeLabel()).toContain('Snoozed')
  })

  it('reads Snoozed with the switch off', async () => {
    store.on = false
    expect(await badgeLabel()).toContain('Snoozed')
  })

  it('takes its list\'s lookup when there is one', async () => {
    expect(await badgeLabel({ value: new Set() })).toContain('Snoozed')
    expect(await badgeLabel({ value: new Set(['t-1']) })).toContain('WIP')
  })
})
