/** The page-switch budget names the top-level page a path shows (web/src/utils/page-switch-latency.ts). */
import { describe, expect, it } from 'vitest';
import { joinSwitch, movePending, newestMoveAt, pageOf, switchStart } from '../../web/src/utils/page-switch-latency';

describe('pageOf', () => {
  it('reads the top-level page of a path', () => {
    expect(pageOf('/')).toBe('');
    expect(pageOf('/org')).toBe('org');
    expect(pageOf('/org/')).toBe('org');
    expect(pageOf('/mail/inbox/123')).toBe('mail');
    // The paths that only lead to Home show Home (utils/home-path.ts).
    expect(pageOf('/tasks/abc-1')).toBe('');
    expect(pageOf('/sessions')).toBe('');
    expect(pageOf('/tasks')).toBe('tasks');
  });
});

describe('switchStart', () => {
  it('starts at the input that moved the address to the page, however long the render took', () => {
    // A click on Home at 1,000; the transition's commit at 2,400 (the old one-second window
    // started such a switch at the commit: the Mac logged 82 ms for a 1 s switch); and one 20 s on.
    expect(switchStart([{ at: 1_000, to: 'org' }], { at: 1_000, shown: '' }, '', 'org', 2_400)).toEqual({ at: 1_000, pressed: true, moves: [] })
    expect(switchStart([{ at: 1_000, to: 'org' }], null, '', 'org', 9_000).at).toBe(1_000)
    // A move whose page has not come in 10 s (the measure gives up then too) starts nothing.
    expect(switchStart([{ at: 1_000, to: 'org' }], null, '', 'org', 21_000)).toEqual({ at: 21_000, pressed: false, moves: [] })
  })

  it('a second click while the first page renders: each page from its own click', () => {
    // Org clicked at 1,000 on Home, Notes at 1,300 while Org still rendered.
    const moves = [{ at: 1_000, to: 'org' }, { at: 1_300, to: 'notes' }]
    const org = switchStart(moves, { at: 1_300, shown: '' }, '', 'org', 1_500)
    expect(org).toEqual({ at: 1_000, pressed: true, moves: [{ at: 1_300, to: 'notes' }] })
    expect(switchStart(org.moves, { at: 1_300, shown: '' }, 'org', 'notes', 1_700)).toEqual({ at: 1_300, pressed: true, moves: [] })
  })

  it('else the last press made on the page shown, within a second; else the commit', () => {
    expect(switchStart([], { at: 1_000, shown: 'org' }, 'org', 'home', 1_300).at).toBe(1_000)
    // A press on another page, or six seconds before (a notification click after typing on Home).
    expect(switchStart([], { at: 1_200, shown: 'notes' }, 'org', 'home', 1_300).at).toBe(1_300)
    expect(switchStart([], { at: 1_000, shown: '' }, '', 'org', 7_000).at).toBe(7_000)
    expect(switchStart([], null, '', 'org', 5_000).at).toBe(5_000)
    // A move to another page is not this one's start, and stays for its own.
    expect(switchStart([{ at: 900, to: 'notes' }], null, '', 'org', 5_000)).toEqual({ at: 5_000, pressed: false, moves: [{ at: 900, to: 'notes' }] })
  })
})

describe('joinSwitch', () => {
  it('with none waiting, the switch as it started', () => {
    expect(joinSwitch(null, { at: 1_000, pressed: true }, '', 'org')).toEqual({ from: '', at: 1_000, measure: true, left: false })
  })

  it('a route that only redirects: the same switch, from its first start, unless it came back where it began', () => {
    // Home to /cron at 1,000; /cron sends on to Routines with no press of his.
    expect(joinSwitch({ from: '', at: 1_000 }, { at: 1_040, pressed: false }, 'cron', 'routines')).toEqual({ from: '', at: 1_000, measure: true, left: false })
    // The phone's /tasks sends back to Home: no switch at all.
    expect(joinSwitch({ from: '', at: 1_000 }, { at: 1_040, pressed: false }, 'tasks', '').measure).toBe(false)
  })

  it('a press while the page before still loads: that one was left, this one starts at its press', () => {
    // Home to Org at 1,000, still loading when he clicked Notes at 1,800 (or Home again).
    expect(joinSwitch({ from: '', at: 1_000 }, { at: 1_800, pressed: true }, 'org', 'notes')).toEqual({ from: 'org', at: 1_800, measure: true, left: true })
    expect(joinSwitch({ from: '', at: 1_000 }, { at: 1_800, pressed: true }, 'org', '')).toEqual({ from: 'org', at: 1_800, measure: true, left: true })
  })
})

describe('movePending', () => {
  it('a move is pending from the press that made it until its page commits, for as long as moves are kept', () => {
    // Org clicked at 1,000 on Home: not committed yet; committed (Org shown): no longer.
    expect(movePending([{ at: 1_000, to: 'org' }], '', 1_100)).toBe(true)
    expect(movePending([{ at: 1_000, to: 'org' }], 'org', 1_100)).toBe(false)
    // One not made yet, and one older than the measure keeps.
    expect(movePending([{ at: 2_000, to: 'org' }], '', 1_100)).toBe(false)
    expect(movePending([{ at: 1_000, to: 'org' }], '', 12_000)).toBe(false)
  })

  it('the newest pending move gives the press a hold is bounded from (newestMoveAt)', () => {
    // Org clicked at 1,000, Notes at 1,500, neither committed: from the last press.
    expect(newestMoveAt([{ at: 1_000, to: 'org' }, { at: 1_500, to: 'notes' }], '', 1_600)).toBe(1_500)
    // A move to the page shown, one not made yet and one older than the moves kept are none.
    expect(newestMoveAt([{ at: 1_000, to: 'org' }, { at: 1_500, to: 'notes' }], 'notes', 1_600)).toBe(1_000)
    expect(newestMoveAt([{ at: 2_000, to: 'org' }], '', 1_600)).toBeNull()
    expect(newestMoveAt([{ at: 1_000, to: 'org' }], '', 12_000)).toBeNull()
    expect(newestMoveAt([], '', 1_600)).toBeNull()
  })

  it('a move left pending to a page that never showed does not end the hold of a switch pressed after it', () => {
    // A link to /notes sent on by the router: its move stays pending (Notes never shows). Org pressed
    // 3 s later and not committed yet: its hold counts from its own press, 100 ms ago, not from 3.1 s ago.
    const at = newestMoveAt([{ at: 1_000, to: 'notes' }, { at: 4_000, to: 'org' }], '', 4_100)
    expect(at).toBe(4_000)
    expect(4_100 - at! < 2_000, 'the switch to Org is still in flight').toBe(true)
  })
})
