/**
 * A permission prompt in a turn another task's note started reaches that task, and never stays
 * only in the user's Needs you with nobody told (src/core/sessions/woken-prompt-notice.ts).
 *
 * 2026-12-18: a lead's "no reply needed" note woke a month-old session; it stopped on an MCP
 * tool's prompt and sat in the user's Needs you for four hours, the lead never told.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-woken-prompt'));

const opener = vi.hoisted(() => ({ text: '' as string | undefined, fail: false }));
vi.mock('../../../src/core/sessions/turn-end-transcript.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/turn-end-transcript.js')>()),
  turnEndTranscript: vi.fn(async () => {
    if (opener.fail) throw new Error('host unreachable');
    return { messages: opener.text === undefined ? [] : [{ role: 'user', text: opener.text }, { role: 'assistant', text: 'ToolSearch', kind: 'tool' }] };
  }),
}));

import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js';
import { turnWakersOf, tellWakersOfPrompt, wokenPromptNoticeText, _resetWokenPromptNotices } from '../../../src/core/sessions/woken-prompt-notice.js';
import { addTask, updateTaskRaw, _resetForTesting } from '../../../src/core/task-manager.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { getQueue } from '../../../src/core/session-message-queue.js';
import { closeDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { WALNUT_HOME } from '../../../src/constants.js';

const LEAD_SID = '11111111-1111-4111-8111-111111111111';
const WOKEN_SID = '22222222-2222-4222-8222-222222222222';

function note(fromTask: string, body: string, extra: Record<string, string> = {}): string {
  return buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Marina lead [11111111]', 'from-session': LEAD_SID, 'from-task': fromTask, host: 'devbox', ...extra }, body });
}
const routingNotice = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'task-routing-policy', note: 'current default instructions, not a work request' }, body: 'Walnut changed your default instructions.' });

beforeEach(() => {
  closeDb();
  closeSessionDb();
  _resetSessionTrackerForTesting();
  _resetForTesting();
  _resetWokenPromptNotices();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
  opener.text = '';
  opener.fail = false;
});
afterEach(() => {
  closeDb();
  closeSessionDb();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});

describe('who woke a turn, from the line that opened it', () => {
  it('a Walnut notice and another task\'s note in one line: the note\'s task woke it', () => {
    const text = `${routingNotice}\n\n${note('lead-task', 'Tick the old line off, then close the task. No reply needed.')}`;
    expect(turnWakersOf(text, 'woken-task')).toEqual([{ taskId: 'lead-task', sessionId: LEAD_SID }]);
  });

  it('the user\'s own words in the line: he started it, no waker', () => {
    expect(turnWakersOf(`${note('lead-task', 'FYI')}\n\nplease also check the logs`, 'woken-task')).toEqual([]);
    expect(turnWakersOf('just my words', 'woken-task')).toEqual([]);
  });

  it('a script\'s note, Walnut\'s own frame, a trigger and its own task are no waker', () => {
    const script = buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'automation: marina', anonymous: 'true' }, body: 'Investigate.' });
    const frame = buildWalnutMessage({ kind: 'peer-note', attrs: { from: 'Walnut (wake clock)', 'from-task': 'lead-task' }, body: 'Time is up.' });
    const trigger = buildWalnutMessage({ kind: 'trigger', attrs: { from: 'Walnut: re-check' }, body: 'Check it.' });
    expect(turnWakersOf(`${script}\n\n${frame}\n\n${trigger}`, 'woken-task')).toEqual([]);
    expect(turnWakersOf(note('woken-task', 'self'), 'woken-task')).toEqual([]);
  });

  it('hint blocks Walnut adds are not the user\'s words', () => {
    const text = `${note('lead-task', 'Close it.')}\n<system-reminder>\nWalnut (team-guidance): be brief.\n</system-reminder>`;
    expect(turnWakersOf(text, 'woken-task').map((w) => w.taskId)).toEqual(['lead-task']);
  });

  it('the notice tells a lead to deny, anyone else to stop it, and never to allow', () => {
    const lead = wokenPromptNoticeText({ task: { id: 'woken-task', title: 'Ticket check' }, toolName: 'mcp__tickets__read', leads: true });
    expect(lead).toContain('answers_ask');
    expect(lead).toContain('outcome="awaiting_human"');
    expect(lead).toContain('about-task="woken-task"');
    const peer = wokenPromptNoticeText({ task: { id: 'woken-task', title: 'Ticket check' }, toolName: 'mcp__tickets__read', leads: false });
    expect(peer).toContain('task_stop');
    expect(peer).not.toContain('answers_ask');
    for (const t of [lead, peer]) expect(t).toContain('Never answer it by allowing the tool yourself');
  });
});

describe('the prompt reaches the task that woke the session', () => {
  async function setup() {
    const { task: lead } = await addTask({ title: 'Marina lead', project: 'Marina' });
    const { task: woken } = await addTask({ title: 'Ticket check', project: 'Marina' });
    await createSessionRecord(LEAD_SID, lead.id, 'Marina', '/tmp/marina');
    await createSessionRecord(WOKEN_SID, woken.id, 'Marina', '/tmp/marina');
    return { lead, woken };
  }
  const told = async (req: string) => (await getQueue(LEAD_SID)).filter((m) => m.id.startsWith(`woken-prompt-${req}-`));

  it('told once, with the tool, however often the CLI asks again', async () => {
    const { lead, woken } = await setup();
    opener.text = `${routingNotice}\n\n${note(lead.id, 'Close the task. No reply needed.')}`;
    const first = await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-1', toolName: 'mcp__tickets__read' });
    expect(first.told).toEqual([lead.id]);
    await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-1', toolName: 'mcp__tickets__read' });
    const rows = await told('req-1');
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain(`"Ticket check" (${woken.id}), which your message woke`);
    expect(rows[0].message).toContain('mcp__tickets__read');
  });

  it('a turn the user started tells nobody: the prompt is his, as before', async () => {
    const { lead } = await setup();
    opener.text = `${note(lead.id, 'FYI')}\n\nand look at the logs too`;
    expect((await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-2', toolName: 'Bash' })).told).toEqual([]);
    expect(await told('req-2')).toEqual([]);
  });

  it('its parent is told too: its subtask notice only rides its next turn', async () => {
    const { lead, woken } = await setup();
    await updateTaskRaw(woken.id, () => ({ parent_task_id: lead.id }));
    opener.text = note(lead.id, 'Go on.');
    expect((await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-3', toolName: 'Bash' })).told).toEqual([lead.id]);
  });

  it('a read that fails is tried again at the CLI\'s next re-ask', async () => {
    const { lead } = await setup();
    opener.text = note(lead.id, 'Go on.');
    opener.fail = true;
    expect((await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-5', toolName: 'Bash' })).told).toEqual([]);
    opener.fail = false;
    expect((await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-5', toolName: 'Bash' })).told).toEqual([lead.id]);
    expect(await told('req-5')).toHaveLength(1);
  });

  it('no transcript, no task: nothing sent, nothing thrown', async () => {
    opener.text = undefined;
    expect((await tellWakersOfPrompt({ sessionId: WOKEN_SID, requestId: 'req-4', toolName: 'Bash' })).told).toEqual([]);
  });
});

// Class guard: every place that turns a prompt into the user's Needs you (the awaiting-human
// phase) also tells the task that woke the turn.
describe('every prompt that moves a task to Needs you tells its waker', () => {
  it('each awaiting-human phase move in src sits beside tellWakersOfPrompt', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.join(process.cwd(), 'src'));
    const sites = files.flatMap((f) => {
      const text = fs.readFileSync(f, 'utf8');
      return [...text.matchAll(/applySessionPhase\([^)]*'session:awaiting-human'/g)].map((m) => ({ f, at: m.index!, text }));
    });
    expect(sites.length).toBeGreaterThanOrEqual(1);
    for (const s of sites) {
      const near = s.text.slice(s.at, s.at + 1200);
      expect(near, path.relative(process.cwd(), s.f)).toContain('tellWakersOfPrompt');
    }
  });
});
