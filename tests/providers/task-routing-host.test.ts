import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createOfflineHost, type HostSlice } from '../../src/providers/offline-host-core.js';
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js';
import { createSendRules } from '../../src/core/sessions/send-rules.js';
import { createOpenItemsText } from '../../src/core/sessions/open-items-text.js';
import { TASK_ROUTING_CONTRACT } from '../../src/core/task-routing-contract.js';

const home = '/fixture/routing';
const mainSid = 'aaaaaaaa-1111-4111-8111-111111111111';
const workerSid = 'bbbbbbbb-2222-4222-8222-222222222222';
const policy = createEnvelopeKit().buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'task-routing-policy' }, body: TASK_ROUTING_CONTRACT });
const dirs: string[] = [];
/** A person's words lead his line, the rule after them (core/sessions/person-words-first.ts); it leads any other line. */
const carries = (text: string) => text.startsWith(policy) || text.endsWith(`\n\n${policy}`);
const journals: Array<{ close: () => void }> = [];
const local = (host: ReturnType<typeof createOfflineHost>, sid: string, args: Record<string, unknown>) =>
  host.handleLocal(home, sid, 'tools.call', { name: 'task_send', args });
function fixture(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-routing-host-'))) {
  dirs.push(dir);
  const writes: { sid: string; text: string; messageId: string; resumed?: boolean }[] = [];
  const live = new Set([mainSid, workerSid]);
  const state = { fail: false, leftOut: false };
  const host = createOfflineHost({ fs, path, dir, now: () => Date.now(),
    randomHex: (n) => randomBytes(n).toString('hex'), keyOf: (value) => createHash('sha1').update(value).digest('hex'),
    kit: createEnvelopeKit(), rules: createSendRules(), openItems: createOpenItemsText(), log: () => {},
    isLive: (sid) => live.has(sid), turnActive: () => false, pendingPrompt: () => null, streamOffset: () => undefined,
    deliver: async (sid, text, messageId) => {
      if (state.fail) return { ok: false, reason: 'offline' };
      writes.push({ sid, text, messageId }); return state.leftOut ? { ok: true, noticeLeftOut: true } : { ok: true };
    },
    resume: async (_home, sid, text, messageId) => { writes.push({ sid, text, messageId, resumed: true }); return { ok: true }; },
  });
  journals.push(host.journal);
  const slice: HostSlice = { v: 1, home, hash: 'policy-one', asOf: Date.now(), host: 'fixture',
    sessions: [{ sid: mainSid, taskId: 'main-task', taskRoutingPolicy: policy, taskRoutingDue: 'due-one' }, { sid: workerSid, taskId: 'work-task' }],
    tasks: [{ id: 'main-task', title: 'Main', phase: 'IN_PROGRESS', project: 'Ask Walnut' },
      { id: 'work-task', title: 'Sorting', phase: 'IN_PROGRESS', project: 'Mobile' }], requests: [] };
  host.configure(slice);
  return { host, writes, live, state, dir, slice };
}
afterEach(() => {
  for (const journal of journals.splice(0)) journal.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('host-local routing policy from the receiving host slice', () => {
  it('the first same-host delivery carries the rule once, journaled as told; workers never get it', async () => {
    const f = fixture();
    const sent = await local(f.host, workerSid, { to: 'main-task', text: 'User asked for independent descriptions', expect_reply: false });
    expect(sent?.ok).toBe(true);
    expect(f.writes[0].text.startsWith(policy)).toBe(true);
    // The next deliveries to the same session, whoever sends them, do not repeat it.
    await f.host.deliverHuman(home, mainSid, 'A new user goal', 'qm-human-one');
    expect(f.writes[1].text).toBe('A new user goal');
    await f.host.deliverHuman(home, workerSid, 'A sorting follow-up', 'qm-worker-one');
    expect(f.writes[2].text).toBe('A sorting follow-up');
    const ask = await local(f.host, mainSid, { to: 'work-task', text: 'Evidence only' });
    const id = ask!.ok ? ask!.result.requestId : '';
    await local(f.host, workerSid, { in_reply_to: id, text: 'Evidence reply' });
    expect(f.writes.at(-1)?.text.startsWith(policy)).toBe(false);
    // The server learns it from the journal: only the led delivery names the key.
    const told = f.host.drain(home).records.filter((r) => r.kind === 'delivery' && (r as { routingTold?: string }).routingTold);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ toSessionId: mainSid, routingTold: 'due-one' });
  });

  it('a notice the daemon left out (the server just gave it) is not journaled as told by this host', async () => {
    // daemon-core.ts createNoticeOnce: the server's path told it; recording it here too would
    // mark it told even if the server's line never ran.
    const f = fixture();
    f.state.leftOut = true;
    await f.host.deliverHuman(home, mainSid, 'first', 'qm-left-1');
    expect(f.host.drain(home).records.filter((r) => (r as { routingTold?: string }).routingTold)).toEqual([]);
    // Not told by this host, so its next delivery offers it again (the daemon decides once more).
    f.state.leftOut = false;
    await f.host.deliverHuman(home, mainSid, 'second', 'qm-left-2');
    expect(f.writes.map((w) => carries(w.text))).toEqual([true, true]);
  });

  it('a new due key (after a compaction or a new prompt) carries it once more', async () => {
    const f = fixture();
    await f.host.deliverHuman(home, mainSid, 'first', 'qm-a');
    await f.host.deliverHuman(home, mainSid, 'second', 'qm-b');
    f.host.configure({ ...f.slice, hash: 'policy-two', sessions: [{ sid: mainSid, taskId: 'main-task', taskRoutingPolicy: policy, taskRoutingDue: 'due-two' }, { sid: workerSid, taskId: 'work-task' }] });
    await f.host.deliverHuman(home, mainSid, 'third', 'qm-c');
    await f.host.deliverHuman(home, mainSid, 'fourth', 'qm-d');
    expect(f.writes.map((w) => carries(w.text))).toEqual([true, false, true, false]);
  });

  it('an offline compact restates the rules even after this host delivered them', async () => {
    const first = fixture();
    await first.host.deliverHuman(home, mainSid, 'first', 'qm-before');
    const compact = await first.host.handle(home, mainSid, 'tools.call', { name: 'open_items', args: { hook: 'compact' } });
    expect(compact.ok && (compact.result as any).hookSpecificOutput.additionalContext).toContain(TASK_ROUTING_CONTRACT);
    // A restarted host has no memory of it: one more copy at worst, never silence.
    const restarted = fixture(first.dir);
    await restarted.host.deliverHuman(home, mainSid, 'after restart', 'qm-after');
    expect(carries(restarted.writes[0].text)).toBe(true);
  });

  it('a slash command reaches the CLI as typed', async () => {
    const f = fixture();
    await f.host.deliverHuman(home, mainSid, '/compact', 'qm-slash');
    expect(f.writes[0].text).toBe('/compact');
  });

  it('recognizes a formal leading policy only, not a quote in human text', async () => {
    const f = fixture();
    await f.host.deliverHuman(home, mainSid, `${policy}\n\nUser goal`, 'qm-formal');
    expect(f.writes[0].text.split(policy)).toHaveLength(2);
    // A formal leading copy counts as not added here: the next message still gets one.
    await f.host.deliverHuman(home, mainSid, `Here is a quote:\n${policy}\nNot configuration`, 'qm-quote');
    expect(f.writes[1].text.endsWith(`Not configuration\n\n${policy}`)).toBe(true);
    expect(f.writes[1].text.split(policy)).toHaveLength(3);
  });

  it('a person\'s words lead his line and the rule follows them; an agent\'s line is led by it', async () => {
    const f = fixture();
    await f.host.deliverHuman(home, mainSid, 'Which account does the gamma deploy use?', 'qm-his');
    expect(f.writes[0].text).toBe(`Which account does the gamma deploy use?\n\n${policy}`);
    // His words that already end with the formal rule are not given a second copy.
    f.host.configure({ ...f.slice, hash: 'policy-two', sessions: [{ sid: mainSid, taskId: 'main-task', taskRoutingPolicy: policy, taskRoutingDue: 'due-two' }, { sid: workerSid, taskId: 'work-task' }] });
    await f.host.deliverHuman(home, mainSid, `Words.\n\n${policy}`, 'qm-his-2');
    expect(f.writes[1].text.split(policy)).toHaveLength(2);
    const g = fixture();
    await local(g.host, workerSid, { to: 'main-task', text: 'A peer note', expect_reply: false });
    expect(g.writes[0].text.startsWith(policy)).toBe(true);
  });

  it('failure retries once, duplicate ids do not send twice, cold resumes get the rule', async () => {
    const f = fixture();
    f.state.fail = true;
    expect((await f.host.deliverHuman(home, mainSid, 'goal', 'qm-retry')).ok).toBe(false);
    f.state.fail = false;
    await Promise.all([1, 2].map(() => f.host.deliverHuman(home, mainSid, 'goal', 'qm-retry')));
    expect(f.writes).toHaveLength(1);
    expect(carries(f.writes[0].text)).toBe(true);
    f.live.delete(mainSid);
    await f.host.deliverHuman(home, mainSid, 'resume goal', 'qm-resume');
    expect(f.writes[1]).toMatchObject({ resumed: true });
    expect(f.writes[1].text).toBe('resume goal');
    // A cold resume as the first delivery carries it.
    const cold = fixture();
    cold.live.delete(mainSid);
    await cold.host.deliverHuman(home, mainSid, 'cold goal', 'qm-cold');
    expect(cold.writes[0]).toMatchObject({ resumed: true });
    expect(carries(cold.writes[0].text)).toBe(true);
  });

  it('a slice with no due key (told, or a current prompt) adds nothing', async () => {
    const f = fixture();
    f.host.configure({ ...f.slice, hash: 'current-prompt', sessions: [{ sid: mainSid, taskId: 'main-task' }, { sid: workerSid, taskId: 'work-task' }] });
    await f.host.deliverHuman(home, mainSid, 'goal', 'qm-current');
    expect(f.writes[0].text).toBe('goal');
  });
});
