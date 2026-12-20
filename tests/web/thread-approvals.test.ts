/**
 * An approval its work waits on shows on the thread's card (2026-11-29, the user: "在这个 thread
 * 里面直接 hyperlink 这个 approval ... 我也可以在这里面 approve，那也可以在正常的 approval 里面
 * approve，都可以"): web/src/components/approvals/thread-approvals.ts picks the card, and
 * ThreadApprovals.tsx draws the same request body as the corner card. The phone's twin:
 * ios-native/WalnutTests/OrgThreadApprovalsTests.swift.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Approval } from '../../web/src/api/approvals';
import type { OrgThread } from '../../web/src/api/org-threads';
import { quietTitle, threadApprovals, threadsToReveal, waitingOn, waitingWords } from '../../web/src/components/approvals/thread-approvals';

const ROOT = path.resolve(__dirname, '../..');
const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Thread ${id}`, state: 'answered', messages: [], createdAt: '2026-11-29T09:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z', ...over,
});
const approval = (id: string, taskId?: string): Approval => ({
  id, what: 'Pay $30.00', digest: 'd', mode: 'tap', untilBack: true, status: 'pending',
  requester: { host: 'mac', ...(taskId ? { taskId, taskTitle: 'Pay the power bill' } : {}) },
  createdAt: '2026-11-29T10:00:00.000Z', expiresAt: '2026-12-29T10:00:00.000Z',
} as Approval);
const ids = (m: Map<string, Approval[]>) => Object.fromEntries([...m].map(([k, v]) => [k, v.map((a) => a.id)]));

describe('which thread card shows an approval', () => {
  it('the thread its asking task works for, by every way a thread names its work', () => {
    const threads = [
      thread('th-tasks', { tasks: ['t-a'] }),
      thread('th-asked', { askedIn: { task: 't-b', title: 'B', ask: 'Pay?', via: 'owner' } }),
      thread('th-below', { owner: { task_id: 't-c', title: 'C' } }),
      thread('th-letter', { letter: { id: 'lt-1', task: 't-d', options: [] } }),
      thread('th-other', { tasks: ['t-z'] }),
    ];
    const out = threadApprovals(threads, [approval('apr-a', 't-a'), approval('apr-b', 't-b'), approval('apr-c', 't-c'), approval('apr-d', 't-d')], []);
    expect(ids(out)).toEqual({ 'th-tasks': ['apr-a'], 'th-asked': ['apr-b'], 'th-below': ['apr-c'], 'th-letter': ['apr-d'] });
  });

  it('a subtask of the thread\'s task, through its parents; the nearest one wins', () => {
    const tasks = [{ id: 't-sub', parent_task_id: 't-lead' }, { id: 't-lead', parent_task_id: 't-vp' }]
    const out = threadApprovals([thread('th-vp', { tasks: ['t-vp'] }), thread('th-lead', { tasks: ['t-lead'] })], [approval('apr-sub', 't-sub')], tasks);
    expect(ids(out)).toEqual({ 'th-lead': ['apr-sub'] });
  });

  it('one card each, the thread changed last, and never a closed one', () => {
    const out = threadApprovals([
      thread('th-old', { tasks: ['t-a'], updatedAt: '2026-11-29T08:00:00.000Z' }),
      thread('th-new', { tasks: ['t-a'], updatedAt: '2026-11-29T12:00:00.000Z' }),
      thread('th-closed', { tasks: ['t-a'], updatedAt: '2026-11-29T13:00:00.000Z', closed: { how: 'acked', at: '2026-11-29T13:00:00.000Z', by: 'human' } }),
    ], [approval('apr-a', 't-a')], []);
    expect(ids(out)).toEqual({ 'th-new': ['apr-a'] });
  });

  it('a script with no task, and a loop in the parents, show on no card', () => {
    const out = threadApprovals([thread('th', { tasks: ['t-z'] })], [approval('apr-none'), approval('apr-loop', 't-x')],
      [{ id: 't-x', parent_task_id: 't-y' }, { id: 't-y', parent_task_id: 't-x' }]);
    expect(out.size).toBe(0);
  });
});

describe('every card of a list shares one reading of it', () => {
  // 2026-12-11, his data: every card of the Org page indexed his whole task list on each draw of the
  // list, nearly always to place no approval (2 s of 2 minutes under live traffic).
  const counted = <T extends object>(list: T[]) => {
    const reads = { n: 0 };
    const map = list.map.bind(list);
    Object.defineProperty(list, 'map', { value: (...a: Parameters<typeof map>) => { reads.n++; return map(...a); } });
    return { list, reads };
  };
  it('reads no task when no approval waits', () => {
    const { list: tasks, reads } = counted([{ id: 't-sub', parent_task_id: 't-lead' }]);
    const threads = [thread('th-lead', { tasks: ['t-lead'] })];
    for (let i = 0; i < 40; i++) expect(threadApprovals(threads, [], tasks).size).toBe(0);
    expect(reads.n).toBe(0);
  });
  it('indexes a task list once for every card that asks, and a new list again', () => {
    const { list: tasks, reads } = counted([{ id: 't-sub', parent_task_id: 't-lead' }]);
    const threads = [thread('th-vp', { tasks: ['t-vp'] }), thread('th-lead', { tasks: ['t-lead'] })];
    for (let i = 0; i < 40; i++) expect(ids(threadApprovals(threads, [approval('apr-sub', 't-sub')], tasks))).toEqual({ 'th-lead': ['apr-sub'] });
    expect(reads.n).toBe(1);
    // The task moved under the VP's task: a new list is read anew.
    const moved = [{ id: 't-sub', parent_task_id: 't-vp' }];
    expect(ids(threadApprovals(threads, [approval('apr-sub', 't-sub')], moved))).toEqual({ 'th-vp': ['apr-sub'] });
  });
});

describe('a folded card with an approval comes into sight', () => {
  it('once for each approval: a new one brings it again, one already shown does not', () => {
    const threads = [thread('th-a', { tasks: ['t-a'], state: 'working' }), thread('th-b', { tasks: ['t-b'], state: 'pending' })];
    const seen = new Set<string>();
    expect(threadsToReveal(threads, [approval('apr-1', 't-a')], [], seen).map((t) => t.id)).toEqual(['th-a']);
    // He folds it again: the same approval does not open it a second time.
    expect(threadsToReveal(threads, [approval('apr-1', 't-a')], [], seen)).toEqual([]);
    expect(threadsToReveal(threads, [approval('apr-1', 't-a'), approval('apr-2', 't-b'), approval('apr-3', 't-a')], [], seen).map((t) => t.id)).toEqual(['th-a', 'th-b']);
    expect([...seen].sort()).toEqual(['apr-1', 'apr-2', 'apr-3']);
  });

  it('the Threads view and the phone open the fold for it', () => {
    const view = fs.readFileSync(path.join(ROOT, 'web/src/components/org/OrgThreads.tsx'), 'utf8');
    // The groups' folds and Pending triage, plain state of this visit: never his kept show-this choices
    // (every group folds since threads_fold_by_state graduated on 2026-12-20: no flat list's lists).
    expect(view).toMatch(/useRevealApprovalThreads\(foldNode, all, tasks, revealCard\)/);
    const reveal = /const revealCard = useLeanCallback\(([^]*?)\}, \[/.exec(view)?.[1] ?? '';
    // `false`: for this visit only, never kept (Threads only keeps the folds he opened himself).
    expect(reveal).toMatch(/openFold\(g, true, false\)/);
    expect(reveal).toMatch(/openList\('triage', true\)/);
    expect(reveal).not.toMatch(/setShow/);
    const phone = fs.readFileSync(path.join(ROOT, 'ios-native/Walnut/Views/Org/OrgThreadsView.swift'), 'utf8');
    expect(phone).toMatch(/\.onChange\(of: folded, initial: true\)/);
    expect(phone).toMatch(/approvalFolds\(sections, all: all\)/);
  });
});

describe('a line never says nothing is for him while an approval waits there', () => {
  it('says how many wait instead', () => {
    expect(waitingWords(1)).toBe('1 approval waits for you');
    expect(waitingWords(3)).toBe('3 approvals wait for you');
    const waiting = new Map([['th-a', 2], ['th-b', 1]]);
    expect(waitingOn([thread('th-a'), thread('th-c')], waiting)).toBe(2);
    expect(waitingOn([], waiting)).toBe(0);
    expect(quietTitle(2)).toBe('2 approvals wait for you below');
    expect(quietTitle(0)).toBe('Nothing for you now');
  });

  // 2026-11-29: the default flat list opened its "1 in progress, nothing for you" list for an
  // approval waiting on a card in it. Every quoted "nothing for you" in the web app and the phone
  // reads the waiting approvals on its own line; a new one that does not fails here.
  it('every such line, on the web and the phone, reads the waiting approvals', () => {
    const roots = ['web/src', 'ios-native/Walnut'];
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); continue; }
        if (!/\.(tsx?|swift)$/.test(e.name) || /\.test\./.test(e.name)) continue;
        fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').forEach((line, i) => {
          if (/['"`][^'"`\n]*nothing for you/i.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
      }
    };
    for (const r of roots) walk(r);
    // The web's quiet title and the phone's (the web's flat list had a third until threads_fold_by_state graduated).
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.filter((h) => !/waiting/.test(h.slice(h.indexOf(': ') + 2)))).toEqual([]);
  });
});

describe('every thread card draws them', () => {
  it('the node\'s own card and the card of a thread from a task below, with the corner card\'s body', () => {
    const cards = fs.readFileSync(path.join(ROOT, 'web/src/components/org/OrgThreads.tsx'), 'utf8');
    expect(cards.match(/<ThreadApprovals\b/g)?.length).toBe(2);
    expect(fs.readFileSync(path.join(ROOT, 'web/src/components/org/PoppedThreadCard.tsx'), 'utf8')).toMatch(/\{approvals\}/);
    const box = fs.readFileSync(path.join(ROOT, 'web/src/components/approvals/ThreadApprovals.tsx'), 'utf8');
    expect(box).toMatch(/<ApprovalBody\b[^>]*onOpen=\{\(\) => openApproval\(a\.id\)\}/);
  });
});
