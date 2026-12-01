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

describe('readRunsOnView: the menu link (review round 4)', () => {
  it('reads the link under the menu note, only a web link with a label', () => {
    expect(readRunsOnView({ ...answer, menuLink: { label: 'How to set up the leader switch', href: 'https://example.invalid/guide#setting-it-up' } })!.menuLink).toEqual({ label: 'How to set up the leader switch', href: 'https://example.invalid/guide#setting-it-up' })
    expect(readRunsOnView(answer)!.menuLink).toBeUndefined()
    // A link that is not a web address is never shown.
    expect(readRunsOnView({ ...answer, menuLink: { label: 'x', href: 'javascript:alert(1)' } })!.menuLink).toBeUndefined()
    expect(readRunsOnView({ ...answer, menuLink: { href: 'https://example.invalid' } })!.menuLink).toBeUndefined()
  })
})

describe('readRunsOnView: the retry key and the row\'s Details (Sol round 2)', () => {
  it('reads the retry key and the details as the server wrote them, and an older server that sends none reads as none', () => {
    const v = readRunsOnView({ ...answer, retry: { host: 'home-pc', label: 'home-pc', action: 'Try home-pc again', title: 'Tries home-pc once more.' }, details: 'home-pc said: the manifest is not valid.' })!
    expect(v.retry).toEqual({ host: 'home-pc', label: 'home-pc', action: 'Try home-pc again', title: 'Tries home-pc once more.' })
    expect(v.details).toBe('home-pc said: the manifest is not valid.')
    const old = readRunsOnView(answer)!
    expect(old.retry).toBeUndefined()
    expect(old.details).toBeNull()
    // A key with no action word is no key.
    expect(readRunsOnView({ ...answer, retry: { host: 'home-pc' } })!.retry).toBeUndefined()
  })
})

describe('readRunsOnView', () => {
  it('reads the answer as the server wrote it', () => {
    const v = readRunsOnView(answer)!
    expect(v.button).toEqual({ label: 'Home Mac', disabled: false })
    expect(v.options.map((o) => [o.key, o.enabled, o.picked, o.dot])).toEqual([['', true, false, null], ['home-mac', true, true, 'off'], ['home-pc', false, false, 'on']])
    expect(v.away?.needs).toBe('Needs Home Mac, which is not answering')
    expect(v.hold).toBeNull()
    expect(v.placedElsewhere).toBe(true)
    expect(v.menuNote).toBe(answer.menuNote)
    expect(v.away?.settingsSave).toBe(true)
    expect(v.facts).toEqual({ picked: 'home-mac', runsNow: '__local__', readable: false, there: 'away' })
  })

  it('an answer with no facts (an older server) reads as nothing known, and its away as one whose settings rest', () => {
    const { facts: _facts, ...older } = answer
    const v = readRunsOnView({ ...older, away: { ...answer.away, settingsSave: undefined } })!
    expect(v.facts).toEqual({ picked: null, runsNow: null, readable: false, there: null })
    expect(v.away?.settingsSave).toBe(false)
  })

  it('a hold with no key (it stays there anyway) reads as one', () => {
    const v = readRunsOnView({ ...answer, hold: { host: 'home-mac', label: 'Home Mac', words: 'Its sign-in changed on Home Mac, and Calendar stays there: cloud-box lacks macOS.', action: null, actionTitle: '' } })!
    expect(v.hold?.action).toBeNull()
  })

  it('an answer that does not apply, or one this page cannot read, is no row', () => {
    expect(readRunsOnView({ pluginId: 'calendar', applies: false, reason: 'only the Mac says where a plugin runs' })).toBeNull()
    expect(readRunsOnView({ ...answer, state: 'somewhere-new' })).toBeNull()
    expect(readRunsOnView(null)).toBeNull()
    expect(readRunsOnView('<html>')).toBeNull()
  })

  it('a row without a name is dropped, never shown blank', () => {
    expect(readRunsOnView({ ...answer, options: [{ key: 'x' }, ...answer.options] })!.options).toHaveLength(3)
  })
})

describe('the calendar while its machine is away', () => {
  const away = { label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering' }

  it('says when the events shown were read, and what waits for it', () => {
    const now = new Date(2026, 10, 29, 9, 30).getTime()
    const read = new Date(2026, 10, 29, 8, 2).toISOString()
    const words = awayStatusWords(away, read, now)
    expect(words.line).toBe('Home Mac is not answering. Events as of 8:02 AM.')
    // Hiding is Walnut's own setting, never the source's: it never waits for the machine (review round 3, blocker 2).
    expect(words.tip).toBe('Home Mac is not answering: these are the events Walnut read at 8:02 AM. Adding, moving and deleting events wait until it answers.')
  })

  it('with nothing read, only the machine', () => {
    expect(awayStatusWords(away, null).line).toBe('Home Mac is not answering.')
  })

  it('the newest read of any source', () => {
    expect(eventsReadAt([
      { lastRefresh: '2026-11-29T08:00:00Z' }, { lastRefresh: null }, { lastRefresh: '2026-11-29T08:02:00Z' },
    ] as never)).toBe('2026-11-29T08:02:00Z')
    expect(eventsReadAt([])).toBeNull()
  })
})

describe('one read of the row, and how the page keeps it (review, 3)', () => {
  beforeEach(() => apiGet.mockReset())

  it('an older server (no such route, or a page where JSON was due) is absent; a row that does not apply is none', async () => {
    apiGet.mockRejectedValueOnce(new ApiError(404, 'Not Found'))
    expect(await fetchRunsOn('calendar')).toEqual({ kind: 'absent' })
    apiGet.mockRejectedValueOnce(new ApiError(200, 'Response body is not valid JSON'))
    expect(await fetchRunsOn('calendar')).toEqual({ kind: 'absent' })
    apiGet.mockResolvedValueOnce({ pluginId: 'calendar', applies: false, reason: 'only the leader says where a plugin runs' })
    expect(await fetchRunsOn('calendar')).toEqual({ kind: 'none' })
    apiGet.mockResolvedValueOnce(answer)
    expect((await fetchRunsOn('calendar')).kind).toBe('view')
  })

  it('a deadline (the route\'s 4 s 503) or a lost link throws, for the page to say so', async () => {
    apiGet.mockRejectedValueOnce(new ApiError(503, 'Walnut could not read where this plugin runs in time; it tries again'))
    await expect(fetchRunsOn('calendar')).rejects.toBeInstanceOf(ApiError)
    apiGet.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(fetchRunsOn('calendar')).rejects.toThrow('Failed to fetch')
  })

  it('a first read that fails is failed; one after a view keeps it, stale, with its read time; the next answer clears it', () => {
    const pending: RunsOnRead = { view: null, status: 'pending', stale: false, readAt: null }
    expect(nextRunsOnRead(pending, null, 1)).toEqual({ view: null, status: 'failed', stale: false, readAt: null })
    const view = readRunsOnView(answer)!
    const shown = nextRunsOnRead(pending, { kind: 'view', view }, 10)
    expect(shown).toEqual({ view, status: 'view', stale: false, readAt: 10 })
    const stale = nextRunsOnRead(shown, null, 20)
    expect(stale).toEqual({ view, status: 'view', stale: true, readAt: 10 })
    expect(nextRunsOnRead(stale, { kind: 'view', view: readRunsOnView(answer)! }, 30)).toEqual({ view, status: 'view', stale: false, readAt: 30 })
    // An older server: the old control stays (the store stops asking).
    expect(nextRunsOnRead(pending, { kind: 'absent' }, 1).status).toBe('absent')
  })
})
