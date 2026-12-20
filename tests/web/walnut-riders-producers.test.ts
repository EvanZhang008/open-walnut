/**
 * The rider list (history-walnut-riders.ts RIDER_NOTICE_OUTCOMES) is closed, so
 * it must name every note the queue actually puts in front of a message. On
 * 2026-10-29 the status push joined the queue's notes without joining the list,
 * and a person's words behind it were drawn inside the notice's card, on the web
 * and on the phone. This pins the three together: the notes the queue prepends,
 * the outcome each producer writes, and the list on both surfaces.
 */
import fs from 'node:fs';
import { quotedStrings } from '../helpers/source-literals';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RIDER_NOTICE_OUTCOMES, splitLeadingRiders } from '@open-walnut/history-walnut-riders';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Each note the queue prepends: where it is built and the outcome it carries. */
const PRODUCERS: Record<string, { file: string; outcome: string | null }> = {
  place: { file: 'src/core/sessions/place-notice.ts', outcome: 'moved' },
  folderMoved: { file: 'src/core/sessions/folder-gone.ts', outcome: 'folder-moved' },
  restart: { file: 'src/core/sessions/restart-notice.ts', outcome: 'restarted' },
  digest: { file: 'src/core/org/org-store.ts', outcome: 'org-update' },
  statusNote: { file: 'src/core/sessions/status-riding.ts', outcome: 'status' },
  appState: { file: 'src/core/sessions/app-state.ts', outcome: null },
  waitNote: { file: 'src/core/task-wait-resume.ts', outcome: 'waiting' },
  retiredNote: { file: 'src/core/org/retired-lead.ts', outcome: 'handed-over' },
  // A request past its deadline, or its reminder, held for the next message (sessions/held-notices.ts).
  heldNotes: { file: 'src/core/session-requests.ts', outcome: 'timeout' },
  // An answer given for the user that was taken back, which its task has not heard yet (sessions/ask-withdraw.ts).
  withdrawn: { file: 'src/core/sessions/ask-withdraw.ts', outcome: 'answer-withdrawn' },
};

describe('the rider list names every note Walnut puts in front of a message', () => {
  it('the queue prepends exactly the notes this test knows', () => {
    const src = read('src/core/session-message-queue.ts');
    const line = src.match(/const notes = \[([^\]]*)\]/);
    expect(line, 'sendMessageToSession composes its notes as `const notes = [...]`').toBeTruthy();
    // The notes that lead every line, a person's too (the App brief; the engine switch's context is
    // the conversation, no rider): sessions/person-words-first.ts.
    const leads = src.match(/const leads = \[([^\]]*)\]/);
    expect(leads, 'sendMessageToSession composes what leads every line as `const leads = [...]`').toBeTruthy();
    const names = [...line![1].split(','), ...leads![1].split(',')].map((s) => s.trim().replace(/\?\.\w+$/, '')).filter((s) => s && s !== 'switchContext');
    // A new note here also needs its outcome in RIDER_NOTICE_OUTCOMES
    // (src/lib/history-walnut-riders.ts) and TimelineInboundMessage.riderOutcomes (iOS).
    // The App's briefs lead and its notes of what changed ride with the others: one producer.
    expect([...new Set(names)].sort()).toEqual(Object.keys(PRODUCERS).sort());
  });

  it('each producer writes the outcome the list holds', () => {
    for (const [name, { file, outcome }] of Object.entries(PRODUCERS)) {
      const src = read(file);
      if (outcome === null) {
        expect(src, `${name} builds an app-state envelope`).toMatch(/kind: 'app-state'/);
        continue;
      }
      expect(src.includes(`'${outcome}'`), `${name} (${file}) writes outcome ${outcome}`).toBe(true);
      expect(RIDER_NOTICE_OUTCOMES, name).toContain(outcome);
    }
    // The status note carries the notices of the tasks a node follows (status-riding.ts
    // renderItems): every kind of them is a rider too (2026-11-10: five drew open above a
    // person's words). Read from the types, so a new kind fails here.
    expect(read('src/core/sessions/status-push.ts')).toMatch(/pendingRiding\(/);
    const union = (file: string, name: string) => {
      const m = read(file).match(new RegExp(`export type ${name} = ([^;]+);`));
      expect(m, `${file} declares ${name}`).toBeTruthy();
      return quotedStrings(m![1]);
    };
    for (const kind of [...union('src/core/sessions/status-riding.ts', 'RideNoticeKind'), ...union('src/core/peers/envelope-kit.ts', 'SubtaskNoticeKind')]) {
      expect(RIDER_NOTICE_OUTCOMES, `followed-task notice ${kind}`).toContain(kind);
    }
    // The changed default instructions go first at the queue's drain (instruction-notice.ts).
    expect(read('src/core/sessions/instruction-notice.ts')).toContain("const OUTCOME = 'task-routing-policy'");
    expect(RIDER_NOTICE_OUTCOMES).toContain('task-routing-policy');
  });

  it('iOS keeps the same list', () => {
    const swift = read('ios-native/Walnut/Timeline/TimelineInboundMessage.swift');
    const set = swift.match(/static let riderOutcomes: Set<String> = \[([^\]]*)\]/);
    expect(set, 'TimelineInboundMessage.riderOutcomes').toBeTruthy();
    const ios = [...set![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(ios.sort()).toEqual([...RIDER_NOTICE_OUTCOMES].sort());
  });

  it('a notice that rides the held fold in front of a message is on the list, or a known gap', () => {
    // Every NOTICE_RIDES outcome waits in the held notices (sessions/wake-policy.ts holdRidingNotice)
    // and goes in front of the next message, a person's words included. One not on the list draws
    // those words inside its card. The gaps below predate this guard (2026-11-23); a new outcome
    // fails until it is on the list on both surfaces, or named here with why.
    // check_unreadable (2026-12-20) rides with check_machine_fault, its sibling: both join the list together.
    const KNOWN_GAPS = ['applied', 'noop', 'switch-expired', 'move-expired', 'adopted', 'released', 'check_machine_fault', 'check_unreadable', 'workspace-remade'];
    const block = read('src/core/sessions/wake-policy.ts').match(/export const NOTICE_RIDES: readonly string\[\] = \[([\s\S]*?)\n\];/);
    expect(block, 'wake-policy.ts declares NOTICE_RIDES').toBeTruthy();
    const rides = quotedStrings(block![1]);
    expect(rides).toContain('note-dropped');
    expect(rides.filter((o) => !RIDER_NOTICE_OUTCOMES.includes(o) && !KNOWN_GAPS.includes(o))).toEqual([]);
    expect(KNOWN_GAPS.filter((o) => RIDER_NOTICE_OUTCOMES.includes(o) || !rides.includes(o)), 'a known gap closed or gone: remove it').toEqual([]);
  });

  it('every outcome on the list splits off a person\'s words', () => {
    for (const outcome of RIDER_NOTICE_OUTCOMES) {
      const note = `<walnut-message kind="notification" from="Walnut" outcome="${outcome}">\nA note.\n</walnut-message>`;
      expect(splitLeadingRiders(`${note}\n\nThe words.`)?.body, outcome).toBe('The words.');
    }
  });
});
