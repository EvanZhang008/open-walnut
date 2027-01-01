/**
 * Whoever looks for the session a message to a task goes to asks sessions/switch-flight.ts whether the
 * task is moving. While it moves, its old session is archived and the new one is not up: a pick by
 * `archived` alone finds nobody, and the message is refused, dropped or starts a second session
 * (2026-12-29, a trigger's alarm lost in a move).
 *
 * The members come from the source: every module that reads a task's sessions and sends to one. A new
 * one that filters on `archived` itself fails here until it uses pickDeliverySession, addressable or
 * takesMessages, or is listed below with the reason a moving task needs nothing from it.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../../../src');
const READS = /\b(getSessionsForTask|sessionsForTask)\(/;
const SENDS = /\b(sendMessageToSession|deliverToSession|performSessionSend|enqueueMessage|continueTaskConversation|startSessionForTask|quickStartSession)\(/;
/** `!x.archived`, `x.archived !== true` and the like, in a pick. */
const OWN_FILTER = /!\s*\w+!?\.archived\b|\.archived\s*(!==|===)\s*(true|false)/;

/** Modules whose own `archived` test is no pick of where a new message goes. */
const NO_PICK: Record<string, string> = {
  'web/routes/sessions.ts': 'lists the sessions a page shows, and reads the plan session a person executes',
  'web/routes/quick-input-v1.ts': 'the session the task names, when it is up; else pickDeliverySession',
  'core/router/wake.ts': 'its items wait in the mailbox, and the next wake hands them over',
  'core/sessions/session-send-core.ts': 'resolveTarget asks movingFrom first',
  'core/sessions/task-start.ts': 'a start is refused while its task moves (isSwitching), and says to message the task',
  'core/sessions/brief-refresh.ts': 'whether a turn runs now',
  'core/sessions/adopt-notice.ts': 'told only inside a running turn, by its own rule',
  'core/sessions/ask-answer.ts': 'whether an answer wakes a running session now; else it goes with the next message',
  'core/approvals/tell-asker.ts': 'the asking session when it is up; else pickDeliverySession by its task',
  'core/workspaces/manager.ts': 'whether a session works in the folder now',
  'core/hosts/exec-grants.ts': 'a letter, not a session',
};

/** Modules that send or start and read `taskConversation` itself, which answers nobody mid-move. */
const CONVERSATION_ALONE: Record<string, string> = {
  'core/sessions/task-session-claim.ts': 'conversationToContinue is built on it',
  'core/sessions/engine-switch.ts': 'the switch itself, and activeSessionFor after it waited for one',
  'core/sessions/engine-switch-watch.ts': 'the resume of a cut switch, and a notice to the asking task',
  'core/sessions/task-start.ts': 'a start is refused while its task moves (isSwitching), and says to message the task',
  'core/sessions/app-state.ts': 'skipped mid-move: it stays pending and goes with the next message',
  'core/transfer/fetch-left-work.ts': 'mid-move it brings and tells nothing (isSwitching): a later try goes to where the task runs then',
  'core/transfer/left-memory.ts': 'mid-move it brings and tells nothing (isSwitching): the next connect looks at where the task runs then',
  'core/transfer/in-task.ts': 'asks for the move itself, then reads where it landed',
};

function* files(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) yield p;
  }
}
const code = (line: string) => !/^\s*(\*|\/\/|\/\*)/.test(line);

describe('a pick of a task\'s session knows a moving task', () => {
  const modules = [...files(SRC)].map((p) => ({ rel: path.relative(SRC, p), lines: fs.readFileSync(p, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter((x) => code(x.l)) }));
  const senders = modules.filter((f) => f.lines.some((x) => READS.test(x.l)) && f.lines.some((x) => SENDS.test(x.l)));

  it('finds the senders in the source', () => {
    expect(senders.length).toBeGreaterThan(25);
    expect(senders.map((s) => s.rel)).toContain('core/routines/executors/session.ts');
  });

  it('none tests `archived` by itself', () => {
    const own = senders.filter((f) => !NO_PICK[f.rel]).flatMap((f) => f.lines.filter((x) => OWN_FILTER.test(x.l)).map((x) => `${f.rel}:${x.n} ${x.l.trim().slice(0, 140)}`));
    expect(own).toEqual([]);
  });

  // A send that waits for a switch is given up by its caller ("timed out") while its message is kept and delivered: it is
  // held and answered at once instead (movingFrom), so nothing but the switch itself and a team move's own line waits.
  it('no send waits for a switch to end', () => {
    const waits = modules.filter((f) => f.lines.some((x) => /\bawaitSwitch\(/.test(x.l))).map((f) => f.rel);
    expect(waits.sort()).toEqual(['core/sessions/engine-switch.ts', 'web/routes/task-move-v1.ts']);
  });

  it('lists no module that needs no exception', () => {
    const stale = Object.keys(NO_PICK).filter((rel) => !senders.find((f) => f.rel === rel)?.lines.some((x) => OWN_FILTER.test(x.l)));
    expect(stale).toEqual([]);
  });

  it('none that sends or starts asks taskConversation, which finds nobody mid-move, in place of conversationToContinue', () => {
    const alone = modules.filter((f) => f.lines.some((x) => /\btaskConversation\(/.test(x.l)) && f.lines.some((x) => SENDS.test(x.l))).map((f) => f.rel);
    expect(alone.sort()).toEqual(Object.keys(CONVERSATION_ALONE).sort());
  });
});
