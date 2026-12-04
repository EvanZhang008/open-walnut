/**
 * What a leader switch moves, keeps on its host and leaves to confirm, in the page's words
 * (web/src/components/settings/sections/leader/switch-plan-model.ts): the confirm's rows before a start (the design's
 * section 4: Moves, Stays on its host, To confirm, Needs attention, with the downtime, this machine afterwards, the way
 * back and the cancel), and after a switch the "Switched" line and the result's rows (section 7). Neutral stand-in names.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeaderHostsFacts, ReadinessCheck, SwitchedFacts } from '../../web/src/api/leader-hosts';
import type { Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';
import { confirmPlanRows, switchConfirm, switchedLine, switchedRows, switchedShown, switchedTitle } from '../../web/src/components/settings/sections/leader/switch-plan-model';

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => ({ 'cloud-box': 'Cloud box', 'home-pc': 'Home PC', 'home-mac': 'Home Mac' } as Record<string, string>)[a] ?? a };
const AT = Date.parse('2026-12-02T05:43:00.000Z'); // 9:43 PM in Los Angeles
const check: ReadinessCheck = { id: 'c1', host: 'cloud-box', machine: 'm-b', startedAt: AT - 60_000, finishedAt: AT - 30_000, verdict: 'ready', rows: [{ key: 'sessions', state: 'ready', facts: { moves: 4, ends: [{ title: 'Scratch', why: 'its folder is outside the data folder.' }] } }] };
const plan = {
  host: 'cloud-box', checkId: 'c1',
  plugins: [
    { id: 'mail', name: 'Mail', group: 'moves' as const, host: null },
    { id: 'cal', name: 'Calendar', group: 'moves' as const, host: null },
    { id: 'browser', name: 'Browser', group: 'stays' as const, host: 'home-pc' },
    { id: 'notes', name: 'Notes', group: 'confirm' as const, host: null, automatic: true as const },
  ],
  sessions: { hosts: ['cloud-box', 'home-pc'], here: 2 },
};
const facts = (over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({ on: true, canAct: true, at: AT, switchPlan: plan, ...over });

describe('the confirm before a start', () => {
  it('the four groups, as the design draws them', () => {
    expect(confirmPlanRows(facts(), check, 'Cloud box', names).map((r) => [r.label, r.text])).toEqual([
      ['Moves', 'The CEO and your routines (4 sessions in the data folder); the Mail and Calendar plugins, which run here. Leads and VPs follow one at a time.'],
      ['Stays on its host', 'Sessions on Cloud box and Home PC; 2 sessions of other tasks on this Mac; the Browser plugin, which runs on Home PC.'],
      ['To confirm', 'The Notes plugin: Automatic would place it on this Mac after the switch. Where it runs shows once this Mac reports it.'],
      ['Needs attention', 'Scratch ends: its folder is outside the data folder. An agent that cannot move keeps working on this Mac.'],
    ]);
  });

  it('a plugin placed on a host that does not run it yet is to confirm there; a group with nothing in it is left out', () => {
    const only = { ...plan, plugins: [{ id: 'notes', name: 'Notes', group: 'confirm' as const, host: 'home-pc' }], sessions: { hosts: [], here: 0 } };
    const rows = confirmPlanRows(facts({ switchPlan: only }), { ...check, rows: [] }, 'Cloud box', names);
    expect(rows.map((r) => r.key)).toEqual(['moves', 'confirm', 'attention']);
    expect(rows[0]!.text).toBe('The CEO and your routines. Leads and VPs follow one at a time.');
    expect(rows[1]!.text).toBe('The Notes plugin: placed on Home PC, it runs on Cloud box until Home PC reports it.');
  });

  it('a plugin that is on but not running here needs attention, with why, and is in no other group', () => {
    const down = { ...plan, plugins: [{ id: 'imap', name: 'IMAP Mail', group: 'attention' as const, host: null, why: 'it needs the Mail plugin, which is not running here.' }], sessions: { hosts: [], here: 0 } };
    const rows = confirmPlanRows(facts({ switchPlan: down }), { ...check, rows: [] }, 'Cloud box', names);
    expect(rows.map((r) => [r.key, r.text])).toEqual([
      ['moves', 'The CEO and your routines. Leads and VPs follow one at a time.'],
      ['attention', 'The IMAP Mail plugin is not running on this Mac: it needs the Mail plugin, which is not running here. An agent that cannot move keeps working on this Mac.'],
    ]);
  });

  it('an older server, or the plan of another check: no plugin is named', () => {
    for (const f of [facts({ switchPlan: undefined }), facts({ switchPlan: { ...plan, checkId: 'c0' } })]) {
      const rows = confirmPlanRows(f, check, 'Cloud box', names);
      expect(rows.map((r) => r.key)).toEqual(['moves', 'attention']);
      expect(rows.map((r) => r.text).join(' ')).not.toMatch(/plugin/);
    }
  });

  it('the whole confirm: the downtime first, then the groups, this Mac afterwards, the way back and the cancel', () => {
    const w = switchConfirm(facts(), check, 'Cloud box', names);
    expect([w.title, w.confirmLabel]).toEqual(['Switch your main Walnut to Cloud box?', 'Switch to Cloud box']);
    expect(w.rows.map((r) => r.label)).toEqual(['Walnut stops', 'Moves', 'Stays on its host', 'To confirm', 'Needs attention', 'This Mac afterwards', 'Switching back', 'Request cancellation']);
    expect(w.rows[0]!.text).toBe('Walnut stops on this Mac and starts on Cloud box from its copy. In rehearsals between two machines it was down 7 to 29 s with a small Walnut, 19 to 42 s with 20 GB.');
    expect(w.rows[5]!.text).toBe("This window shows Cloud box's Walnut. Copying back starts when this Mac reconnects; it leads nothing.");
  });
});

describe('after a switch: Switched', () => {
  const at: Names = { local: 'cloud-box', localWords: 'cloud-box', host: names.host };
  const switched: SwitchedFacts = {
    id: 's1', from: 'm-a', fromHost: 'home-mac', ledAt: '2026-12-02T05:42:00.000Z', downtimeMs: 14_200,
    sessions: { moved: 4, ended: [{ title: 'Scratch', why: 'its folder is outside the data folder' }], hosts: ['home-pc'] },
    agents: { moved: 3, of: 3, waiting: 0, stayed: [] },
    plugins: [
      { id: 'mail', name: 'Mail', group: 'moves', host: null },
      { id: 'browser', name: 'Browser', group: 'stays', host: 'home-pc' },
      { id: 'notes', name: 'Notes', group: 'confirm', host: 'home-mac', automatic: true },
    ],
    copyBack: { host: 'home-mac', state: 'waits', unreachable: true },
  };

  it('the line under Hosts and the title', () => {
    expect(switchedLine(switched, at)).toEqual({ word: 'Switched', tone: 'ok', text: 'Your main Walnut runs on cloud-box since 9:42 PM. Walnut was down 14 s.' });
    expect(switchedLine({ ...switched, downtimeMs: null }, at).text).toBe('Your main Walnut runs on cloud-box since 9:42 PM.');
    expect(switchedTitle(switched, at)).toBe('Switched to cloud-box at 9:42 PM');
  });

  it('the four rows, as the design draws them', () => {
    expect(switchedRows(switched, at).map((r) => [r.label, r.text, r.word?.text ?? null])).toEqual([
      ['Moved', 'The CEO and your routines (4 sessions in the data folder); the Mail plugin runs here now. Leads and VPs: 3 of 3 moved.', 'Done'],
      ['Stayed on its host', 'Sessions on Home PC; the Browser plugin, which runs on Home PC.', null],
      ['To confirm', 'The Notes plugin is placed on Home Mac by Automatic; it runs here until Home Mac reports it running.', 'Runs here'],
      ['Needs attention', 'Scratch ended: its folder is outside the data folder; its transcript stays on Home Mac. Copying back starts when Home Mac reconnects.', '2 items'],
    ]);
  });

  it('agents still moving, one that stayed, no copy back to wait for', () => {
    const rows = switchedRows({ ...switched, agents: { moved: 1, of: 3, waiting: 1, stayed: [{ title: 'Ops lead', why: 'its folder is on Home Mac only.' }] }, sessions: { moved: 0, ended: [], hosts: [] }, plugins: [], copyBack: { host: 'home-mac', state: 'landed', unreachable: false } }, at);
    expect(rows.map((r) => [r.key, r.text, r.word?.text])).toEqual([
      ['moves', 'The CEO and your routines. Leads and VPs: 1 of 3 moved, 1 still moving.', 'Moving'],
      ['attention', 'Ops lead stayed on Home Mac: its folder is on Home Mac only.', '1 item'],
    ]);
  });

  it('a plugin that is on but does not run on the new leader needs attention and counts as an item', () => {
    const rows = switchedRows({ ...switched, agents: null, sessions: { moved: 0, ended: [], hosts: [] }, plugins: [{ id: 'imap', name: 'IMAP Mail', group: 'attention', host: null, why: 'it needs the Mail plugin, which is not running here' }], copyBack: null }, at);
    expect(rows.map((r) => [r.key, r.text, r.word?.text])).toEqual([
      ['moves', 'The CEO and your routines. No lead or VP had to move.', 'Done'],
      ['attention', 'The IMAP Mail plugin is not running on cloud-box: it needs the Mail plugin, which is not running here.', '1 item'],
    ]);
  });

  it('no copy back landed yet with the old machine reachable: not "reconnects"', () => {
    const rows = switchedRows({ ...switched, agents: null, sessions: { moved: 0, ended: [], hosts: [] }, plugins: [], copyBack: { host: 'home-mac', state: 'waits', unreachable: false } }, at);
    expect(rows.find((r) => r.key === 'attention')?.text).toBe('The first copy back to Home Mac has not landed yet.');
  });

  it('shown until closed', () => {
    expect(switchedShown(facts({ switched }), null)).toBe(true);
    expect(switchedShown(facts({ switched }), 's1')).toBe(false);
    expect(switchedShown(facts({ switched }), 's0')).toBe(true);
    expect(switchedShown(facts(), null)).toBe(false);
  });
});
