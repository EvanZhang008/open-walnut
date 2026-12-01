/**
 * The page's side of a plugin's "Runs on" row: reading the server's answer (web/src/api/plugin-runs-on.ts)
 * and the calendar's status while its machine is away (web/src/components/calendar/calendar-away.tsx).
 * Fake machines only (Home Mac, home-pc).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const apiGet = vi.fn()
vi.mock('../../web/src/api/client', () => ({ apiGet: (...a: unknown[]) => apiGet(...a), apiPost: vi.fn(), apiPut: vi.fn() }))

import { fetchRunsOn, readRunsOnView } from '../../web/src/api/plugin-runs-on'
import { ApiError } from '../../web/src/api/api-error'
import { nextRunsOnRead, type RunsOnRead } from '../../web/src/hooks/usePluginRunsOn'
import { awayStatusWords, eventsReadAt } from '../../web/src/components/calendar/calendar-away'

const answer = {
  pluginId: 'calendar', applies: true, state: 'chosen', chosen: 'home-mac', runsOn: 'home-mac', runsOnLabel: 'Home Mac', elsewhere: true, placedElsewhere: true,
  button: { label: 'Home Mac', disabled: false },
  help: { text: 'Home Mac is not answering.', tone: null },
  options: [
    { key: '', name: 'Automatic', detail: 'Uses Home Mac, because cloud-box lacks macOS', enabled: true, picked: false, dot: null },
    { key: 'home-mac', name: 'Home Mac', detail: 'In use: macOS. Stays here if Walnut moves', enabled: true, picked: true, dot: 'off' },
    { key: 'home-pc', name: 'home-pc', detail: 'Windows: needs macOS', enabled: false, picked: false, dot: 'on' },
  ],
  away: { host: 'home-mac', label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering', settingsSave: true },
  hold: null,
  menuNote: 'cloud-box is not listed: it lacks macOS. To keep Calendar off Home Mac, turn it off.',
  facts: { picked: 'home-mac', runsNow: '__local__', readable: false, there: 'away' },
  needs: null,
}

describe('readRunsOnView: the help link and the offline retry (review round 4)', () => {
  it('reads the link inside the help sentence only as a web link with words, and the offline words of the retry key', () => {
    const link = { text: 'Install it there', href: 'https://example.invalid/guide#install' }
    expect(readRunsOnView({ ...answer, helpLink: link })!.helpLink).toEqual(link)
    expect(readRunsOnView(answer)!.helpLink).toBeUndefined()
    expect(readRunsOnView({ ...answer, helpLink: { text: 'x', href: 'javascript:alert(1)' } })!.helpLink).toBeUndefined()
    const retry = { host: 'home-pc', label: 'home-pc', action: 'Try home-pc again', title: 'Tries home-pc once more.', offline: "home-pc is offline. Try again when it's back." }
    expect(readRunsOnView({ ...answer, retry })!.retry).toEqual(retry)
    expect(readRunsOnView({ ...answer, retry: { ...retry, offline: undefined } })!.retry!.offline).toBeUndefined()
  })
})
