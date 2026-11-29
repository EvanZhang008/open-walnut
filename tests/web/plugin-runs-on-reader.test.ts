/**
 * The page's side of a plugin's "Runs on" row: reading the server's answer (web/src/api/plugin-runs-on.ts)
 * and the calendar's status while its machine is away (web/src/components/calendar/calendar-away.tsx).
 * Fake machines only (Home Mac, home-pc).
 */
import { describe, it, expect } from 'vitest'
import { readRunsOnView } from '../../web/src/api/plugin-runs-on'
import { awayStatusWords, eventsReadAt } from '../../web/src/components/calendar/calendar-away'

const answer = {
  pluginId: 'calendar', applies: true, state: 'chosen', chosen: 'home-mac', runsOn: 'home-mac', runsOnLabel: 'Home Mac', elsewhere: true,
  button: { label: 'Home Mac', disabled: false },
  help: { text: 'Home Mac is not answering.', tone: null },
  options: [
    { key: '', name: 'Automatic', detail: 'Uses Home Mac, because cloud-box lacks macOS', enabled: true, picked: false, dot: null },
    { key: 'home-mac', name: 'Home Mac', detail: 'In use: macOS. Stays here if Walnut moves', enabled: true, picked: true, dot: 'off' },
    { key: 'home-pc', name: 'home-pc', detail: 'Windows: needs macOS', enabled: false, picked: false, dot: 'on' },
  ],
  away: { host: 'home-mac', label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering' },
  hold: null,
  needs: null,
}

describe('readRunsOnView', () => {
  it('reads the answer as the server wrote it', () => {
    const v = readRunsOnView(answer)!
    expect(v.button).toEqual({ label: 'Home Mac', disabled: false })
    expect(v.options.map((o) => [o.key, o.enabled, o.picked, o.dot])).toEqual([['', true, false, null], ['home-mac', true, true, 'off'], ['home-pc', false, false, 'on']])
    expect(v.away?.needs).toBe('Needs Home Mac, which is not answering')
    expect(v.hold).toBeNull()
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
    expect(words.tip).toBe('Home Mac is not answering: these are the events Walnut read at 8:02 AM. Adding, moving and deleting events wait until it answers; hiding events still works.')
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
