/**
 * A leader switch's words in Settings > Remote Hosts (web/src/components/settings/sections/leader/switch-model.ts):
 * nothing without a switch, one done, or one that ended over an hour ago; starting, its steps while it runs (in their
 * order, the Nth row step N of 5) with the one cancel key only while the server reads it as
 * cancellable, the request asked, a stop before the commit (resume only where the last check found the way back, else
 * the command), a stop after it (Finish the switch, a request that came too late said so), cancelled, rolled back for
 * another reason, refused by its job, and what the page last heard once its reads fail. Neutral stand-in names.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeaderHostsFacts, WindowSwitch } from '../../web/src/api/leader-hosts';
import type { Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';
import { SHOW_ENDED_MS, SWITCH_STEPS, switchEnded, switchShown, switchView } from '../../web/src/components/settings/sections/leader/switch-model';

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => a };
const AT = Date.parse('2026-12-02T05:43:00.000Z'); // 9:43 PM in Los Angeles

function sw(over: Partial<WindowSwitch> = {}): WindowSwitch {
  return {
    id: '20261202T054200-abc123', to: 'm-b', host: 'cloud-box', step: 'handover', running: true, cancellable: true, committed: false, cancelAsked: false,
    startedAt: '2026-12-02T05:42:00.000Z', startedBy: { machine: 'm-a', via: 'window' }, rollbackWhy: null, refused: null,
    last: { step: 'handover', at: '2026-12-02T05:42:20.000Z' }, ...over,
  };
}
const LEADING = { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } };
function facts(s: WindowSwitch | null, over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts {
  return { on: true, canAct: true, at: AT, here: LEADING, switch: s, switchResume: { host: 'cloud-box', refusal: null }, ...over };
}
const view = (s: WindowSwitch | null, over: Partial<LeaderHostsFacts> = {}, o: { failedSince?: number } = {}) => switchView(facts(s, over), names, { now: AT, ...o });

describe('the steps are listed in their order', () => {
  // The head says "step N of 5": the Nth row is that step, at every step, running or stopped (a step now moved to the
  // top read as step 1 still going while the two after it were done: the tour's recording, 2026-12-04).
  for (const step of SWITCH_STEPS) {
    for (const running of [true, false]) {
      it(`${step}, ${running ? 'running' : 'stopped'}: the rows in step order, the one now at its number`, () => {
        const v = view(sw({ step, running, cancellable: step === 'handover', committed: step === 'hand-off', last: { step, at: '2026-12-02T05:42:20.000Z' } }));
        expect(v?.steps.length).toBe(SWITCH_STEPS.length);
        expect(v!.steps.map((r) => r.key)).toEqual([...SWITCH_STEPS]);
        const n = SWITCH_STEPS.indexOf(step) + 1;
        expect(v!.steps.map((r) => r.state)).toEqual(SWITCH_STEPS.map((_, i) => (i + 1 < n ? 'done' : i + 1 === n ? 'now' : 'next')));
      });
    }
  }
});

describe('the help names only the keys the view offers', () => {
  // A switch stopped past its handover said "Request cancellation rolls it back" with no such key (the tour's
  // recording, 2026-12-04): every stopped or running view is checked, at the machine and elsewhere, the gate open or closed.
  for (const step of SWITCH_STEPS) {
    for (const running of [true, false]) {
      for (const committed of [false, true]) {
        for (const canAct of [true, false]) {
          for (const refusal of [null, { code: 'unchecked', why: 'no check found the way back' }]) {
            const label = `${step}, ${running ? 'running' : 'stopped'}${committed ? ', committed' : ''}, ${canAct ? 'here' : 'elsewhere'}, gate ${refusal ? 'closed' : 'open'}`;
            it(label, () => {
              const v = view(sw({ step, running, committed, cancellable: step === 'handover' && !committed, last: { step, at: '2026-12-02T05:42:20.000Z' } }), { canAct, switchResume: { host: 'cloud-box', refusal } });
              if (!v) return;
              const help = v.help ?? '';
              if (help.includes('Request cancellation')) expect(v.cancel).toBe('offer');
              if (help.includes('Recheck and resume')) expect(v.resume).toBe('recheck');
              if (help.includes('Finish the switch')) expect(v.finish).toBe(true);
            });
          }
        }
      }
    }
  }
});

describe('the switch as the window shows it', () => {
  it('none, done, ended over an hour ago, or the experiment off: nothing', () => {
    expect(view(null)).toBeNull();
    expect(view(sw({ step: 'done', running: false }))).toBeNull();
    const old = new Date(AT - SHOW_ENDED_MS - 1).toISOString();
    expect(view(sw({ step: 'rolled-back', running: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at: old } }))).toBeNull();
    expect(switchView({ ...facts(sw()), on: false }, names, { now: AT })).toBeNull();
  });

  it('starting: its job has not written a step yet, and nothing is offered', () => {
    const v = view(sw({ step: 'preflight', last: null, cancellable: false }))!;
    expect([v.phase, v.word, v.text, v.cancel]).toEqual(['starting', 'Switching', 'Starting the switch to cloud-box.', null]);
    expect(v.help).toBe('This Mac runs as usual while it checks again.');
  });

  it('running: step 2 of 5, the steps in their order (the second row is the one now), and one cancel key', () => {
    const v = view(sw())!;
    expect([v.phase, v.word, v.tone, v.text]).toEqual(['running', 'Switching', 'live', 'Moving your main Walnut to cloud-box: step 2 of 5.']);
    expect(v.help).toBe('This Mac runs as usual until step 3; then Walnut is down for a few seconds while cloud-box takes over.');
    expect(v.steps.map((s) => `${s.state} ${s.title}`)).toEqual([
      'done Checks cloud-box and the witnesses again',
      'now Hands the write permission over to cloud-box',
      'next Stops Walnut on this Mac and sends the last changes',
      'next cloud-box takes over',
      'next This Mac turns into a standby',
    ]);
    expect([v.cancel, v.resume, v.finish]).toEqual(['offer', null, false]);
    // Asked: the job's answer is waited for; a phone only reads.
    expect(view(sw({ cancelAsked: true }))!).toMatchObject({ cancel: 'asked', help: 'Cancellation requested: the switch rolls back at its next step if it still can.' });
    expect(view(sw(), { canAct: false })!.cancel).toBeNull();
    // The server reads it as no longer cancellable: no key, whatever its step.
    expect(view(sw({ cancellable: false }))!.cancel).toBeNull();
  });

  it('stopped before the commit: Recheck and resume where the last check found the way back, else only the command', () => {
    const open = view(sw({ running: false }))!;
    expect([open.phase, open.word, open.text, open.resume, open.command, open.cancel]).toEqual(['stopped', 'Waits for you', 'The switch to cloud-box stopped at step 2 of 5.', 'recheck', null, 'offer']);
    expect(open.help).toBe('Recheck and resume goes on only if it is safe; Request cancellation rolls it back. Neither loses anything.');
    const closed = view(sw({ running: false }), { switchResume: { host: 'cloud-box', refusal: { code: 'not_ready', why: 'your main Walnut could not move back here after this switch' } } })!;
    expect([closed.resume, closed.command, closed.help]).toEqual(['command', 'walnut leader switch --resume', 'Resuming is not offered here: your main Walnut could not move back here after this switch.']);
    // An older server says nothing of the gate: closed.
    expect(view(sw({ running: false }), { switchResume: undefined })!.resume).toBe('command');
    expect(view(sw({ running: false }), { canAct: false })!).toMatchObject({ resume: null, command: null, cancel: null });
  });

  it('stopped after the commit: only forward, and a request that came too late says so', () => {
    const v = view(sw({ running: false, committed: true, cancellable: false, step: 'hand-off' }))!;
    expect([v.phase, v.text, v.finish, v.cancel, v.help]).toEqual(['stopped-committed', 'The witnesses accepted cloud-box, but the switch stopped at step 5 of 5.', true, null, 'It only goes forward now: Finish the switch completes it.']);
    expect(view(sw({ running: false, committed: true, cancellable: false, cancelAsked: true, step: 'wait-target' }))!.help)
      .toBe('Not cancelled: the witnesses had accepted cloud-box when the request came, so the switch only goes forward.');
  });

  it('a cancel asked after the final mark: too late, said while it goes on and once it is done; never Cancelled or Requested', () => {
    const late = '2026-12-02T05:42:30.000Z';
    expect(view(sw({ step: 'wait-target', cancellable: false, cancelAsked: true, cancelTooLate: late }))!)
      .toMatchObject({ phase: 'running', cancel: null, help: 'Not cancelled: the request came after this Mac had stopped for the switch, so the switch goes on to its end.' });
    expect(view(sw({ step: 'wait-target', running: false, cancellable: false, cancelTooLate: late }))!.help)
      .toBe('Not cancelled: the request came after this Mac had stopped for the switch, so the switch goes on to its end.');
    expect(view(sw({ step: 'done', running: false, cancellable: false, committed: true, cancelTooLate: late, last: { step: 'done', at: '2026-12-02T05:43:00.000Z' } }))!)
      .toMatchObject({ phase: 'not-cancelled', word: 'Not cancelled', tone: 'warn', text: 'cloud-box took over: the cancellation asked at 9:42 PM came after this Mac had stopped for the switch, so it went on.', help: 'Your main Walnut runs on cloud-box now.' });
    // Over an hour later, or a done switch with no late cancel: nothing.
    expect(view(sw({ step: 'done', running: false, committed: true, cancelTooLate: late, last: { step: 'done', at: new Date(AT - SHOW_ENDED_MS - 1).toISOString() } }))).toBeNull();
  });

  it('ended: cancelled, rolled back for another reason, or refused by its job as it wrote it', () => {
    const at = '2026-12-02T05:43:00.000Z';
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at } }))!)
      .toMatchObject({ phase: 'cancelled', word: 'Cancelled', text: 'The switch to cloud-box rolled back at 9:43 PM. Your main Walnut runs on this Mac again.', steps: [] });
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cloud-box gave up: its trial failed.', last: { step: 'rolled-back', at } }))!)
      .toMatchObject({ phase: 'rolled-back', word: 'Rolled back', text: 'The switch to cloud-box rolled back at 9:43 PM: cloud-box gave up: its trial failed. Your main Walnut runs on this Mac again.' });
    // Rolled back by its record, but the witnesses name the new leader: not cancelled. Not yet leading again: said so.
    const lost = { here: { ...LEADING, permit: { state: 'lost', mayAct: false, remainingMs: 0, lostTo: 'm-b' } } };
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at } }), lost)!)
      .toMatchObject({ phase: 'not-cancelled', word: 'Not cancelled', tone: 'warn', text: 'cloud-box took over before the cancellation could stop it: the witnesses name it, and this Mac no longer holds the write permission.', help: 'Your main Walnut runs on cloud-box now.' });
    // Lost for another cause: another machine named, or none (another server of this Mac took its lock). Never "took over".
    const toOther = { here: { ...LEADING, permit: { state: 'lost', mayAct: false, remainingMs: 0, lostTo: 'm-c' } }, hosts: { 'spare-box': { machine: 'm-c', role: null, switchTarget: false } } };
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at } }), toOther)!)
      .toMatchObject({ phase: 'cancelled', word: 'Cancelled', tone: 'warn', text: 'The switch to cloud-box rolled back at 9:43 PM, but this Mac no longer holds the write permission: the witnesses name spare-box.', help: 'On this Mac, walnut leader status says which Walnut leads.' });
    const lockTaken = { here: { ...LEADING, permit: { state: 'lost', mayAct: false, remainingMs: 0 } } };
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cloud-box gave up: its trial failed.', last: { step: 'rolled-back', at } }), lockTaken)!)
      .toMatchObject({ phase: 'rolled-back', tone: 'warn', text: 'The switch to cloud-box rolled back at 9:43 PM: cloud-box gave up: its trial failed, but this Mac no longer holds the write permission.' });
    const waiting = { here: { ...LEADING, permit: { state: 'waiting', mayAct: false, remainingMs: 0 } } };
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at } }), waiting)!.text)
      .toBe('The switch to cloud-box rolled back at 9:43 PM. This Mac takes the write permission back once its handover runs out (up to a minute).');
    expect(view(sw({ step: 'rolled-back', running: false, cancellable: false, refused: 'the standby copy is 9 min behind', last: null }))!)
      .toMatchObject({ phase: 'refused', word: 'Not ready', text: 'The switch to cloud-box was refused: the standby copy is 9 min behind. Nothing changed; this Mac runs as usual.' });
  });

  it('reads that fail while it runs: what the page last heard, no cancel, the status command', () => {
    const v = view(sw(), { at: AT - 12_000 }, { failedSince: AT - 5_000 })!;
    expect([v.phase, v.word, v.text, v.cancel, v.command]).toEqual(['no-update', 'No update', 'Reconnecting. Last update 12 s ago: step 2 of 5. This page shows what it last heard.', null, 'walnut leader switch --status']);
  });
});

describe('which switch the page shows (its row and the Hosts line, one rule)', () => {
  it('one under way always; one that ended until it is closed (Close, or a check of its row opened)', () => {
    const ended = view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at: '2026-12-02T05:43:00.000Z' } }))!;
    const live = view(sw())!;
    expect([switchEnded(ended), switchEnded(live)]).toEqual([true, false]);
    expect(switchShown(ended, '20261202T054200-abc123', null)).toBe(true);
    expect(switchShown(ended, '20261202T054200-abc123', '20261202T054200-abc123')).toBe(false);
    expect(switchShown(ended, '20261202T054200-abc123', 'an-older-one')).toBe(true);
    expect(switchShown(live, '20261202T054200-abc123', '20261202T054200-abc123')).toBe(true);
  });
});

describe('how long Walnut has been down', () => {
  // The design's section 5: "step 5 of 8. Walnut has been down 7 s." From the switch stop on this server no longer
  // answers: the page counts from its first failed read once the switch was at its stop (step 3 on), or from the
  // record's stop when a server says it.
  it('reads failing from step 3: counted from the first failed read, and the page ticks', () => {
    const v = view(sw({ step: 'stop-source', cancellable: false, last: { step: 'stop-source', at: '2026-12-02T05:42:58.000Z' } }), { at: AT - 7_000 }, { failedSince: AT - 7_000 })!;
    expect([v.phase, v.downSince]).toEqual(['no-update', AT - 7_000]);
    expect(v.text).toBe('Reconnecting. Last update 7 s ago: step 3 of 5. Walnut has been down 7 s. This page shows what it last heard.');
  });

  it('reads failing before the stop (step 2): no downtime is claimed, the link may be what is down', () => {
    const v = view(sw(), { at: AT - 12_000 }, { failedSince: AT - 5_000 })!;
    expect([v.phase, v.downSince]).toEqual(['no-update', null]);
    expect(v.text).not.toMatch(/down/);
  });

  it('the record\'s stop, when a server says it: counted from it, in minutes past one', () => {
    const stoppedAt = new Date(AT - 3 * 60_000).toISOString();
    const v = view(sw({ step: 'wait-target', running: false, cancellable: false, stoppedAt, last: { step: 'wait-target', at: stoppedAt } }))!;
    expect([v.phase, v.downSince]).toEqual(['stopped', AT - 3 * 60_000]);
    expect(v.text).toBe('The switch to cloud-box stopped at step 4 of 5. Walnut has been down 3 min.');
  });

  it('stopped after the commit: the new leader may run, so only since when this machine stopped', () => {
    const stoppedAt = new Date(AT - 90_000).toISOString();
    const v = view(sw({ step: 'wait-target', running: false, cancellable: false, committed: true, stoppedAt, last: { step: 'wait-target', at: stoppedAt } }))!;
    expect(v.phase).toBe('stopped-committed');
    expect(v.text).toMatch(/ Walnut on this Mac stopped 2 min ago\.$/);
    expect(v.text).not.toMatch(/has been down/);
  });

  it('a switch that ended says no downtime', () => {
    const v = view(sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand' }), {}, { failedSince: AT - 5_000 })!;
    expect(v.text).not.toMatch(/down/);
  });
});
