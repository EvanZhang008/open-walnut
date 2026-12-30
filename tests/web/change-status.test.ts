import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import type { ChangeSnapshot, ChangeStage } from '../../src/core/changes/model';

// A change link's pill and card (web ChangePill.tsx, ChangeCard.tsx, change-status.ts): the words
// after the link's name, the fold of a long run of stages not reached, and a stage's live detail.
// Placement and pixels are the browser's (tests/e2e/browser/change-status.spec.ts).
vi.mock('@/hooks/useMenuPlacement', () => ({
  useMenuPlacement: () => ({ top: 10, left: 10, maxHeight: 400, side: 'down' }),
  menuPlacementStyle: () => ({}),
}));
const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('@/api/client', () => ({ apiGet: (...a: unknown[]) => apiGet(...a), apiPost: (...a: unknown[]) => apiPost(...a) }));
const { stageRows, changeOfTag, reviewFacts, changeHeadline, deployCounts, stageTime, trackGroups, FOLD_AT } = await import('../../web/src/components/tasks/change-status');
const { ChangePill } = await import('../../web/src/components/tasks/ChangePill');

const URL_CR = 'https://review.acme.dev/CR-1001';
const TAG = `cr:${URL_CR}`;
const st = (name: string, status: ChangeStage['status'], extra: Partial<ChangeStage> = {}): ChangeStage => ({ name, status, ...extra });

function pipeline(): ChangeStage[] {
  return [
    st('beta-box1', 'done', { target: 'box-one', at: '2026-11-16T10:00:00Z' }),
    st('prod-box1', 'waiting', { prod: true, note: 'approval running', blocker: { kind: 'bake', text: 'Bake Time: 3 hours 20 minutes left' } }),
    st('prod-box2', 'pending', { prod: true, note: 'waits for prod-box1' }),
    ...Array.from({ length: 8 }, (_, i) => st(`prod-box${i + 3}`, 'pending', { prod: true })),
  ];
}

function snapshot(over: Partial<ChangeSnapshot> = {}): ChangeSnapshot {
  return {
    provider: 'acme:reviews', url: URL_CR, label: 'CR-1001', title: 'Sort the seed list by sowing month',
    review: { state: 'merged', revision: 2, approvals: { got: 1, need: 1 }, checks: { passed: 4, failed: 0, pending: 0 } },
    deploy: { pipeline: 'acme-deployer', url: 'https://pipelines.acme.dev/acme-deployer', commit: '0000001', stages: pipeline(), done: false, last: 'prod-box1' },
    checkedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
    ...over,
  };
}

describe('change-status rules', () => {
  it('finds the snapshot by the tag URL', () => {
    const snap = snapshot();
    expect(changeOfTag({ id: 't', change_status: { [URL_CR]: snap } }, TAG)).toBe(snap);
    expect(changeOfTag({ id: 't', change_status: {} }, TAG)).toBeUndefined();
    expect(changeOfTag({ id: 't', change_status: { [URL_CR]: snap } }, 'cr:CR-1001')).toBeUndefined();
  });

  it('never gives a GitHub pull request a change pill: the pull request pill shows it', () => {
    const pr = 'https://github.com/acme/app/pull/41';
    expect(changeOfTag({ id: 't', change_status: { [pr]: snapshot({ url: pr }) } }, `pr:${pr}`)).toBeUndefined();
  });

  it('keeps the stages that ask for a look and folds every other run of two or more', () => {
    const rows = stageRows(pipeline(), 'prod-box1');
    expect(rows.map((r) => r.kind === 'stage' ? r.stage.name : `fold:${r.status}:${r.stages.length}`)).toEqual(['beta-box1', 'prod-box1', 'prod-box2', 'fold:pending:8']);
    // Opened, the fold draws its stages again.
    const fold = rows.at(-1)!;
    expect(fold.kind).toBe('fold');
    const opened = stageRows(pipeline(), 'prod-box1', new Set([fold.kind === 'fold' ? fold.stages[0]!.name : '']));
    // An opened fold leads with the row that folds it again.
    expect(opened.map((r) => r.kind === 'stage' ? r.stage.name : `${r.kind}:${r.status}`).slice(0, 5)).toEqual(['beta-box1', 'prod-box1', 'prod-box2', 'hide:pending', 'prod-box3']);
    expect(opened.filter((r) => r.kind === 'stage')).toHaveLength(11);
  });

  it('folds runs of deployed stages too, around a stuck one (a long pipeline)', () => {
    const stages = [
      ...Array.from({ length: 5 }, (_, i) => st(`build-box${i}`, 'done')),
      st('build-box5', 'blocked', { blocker: { kind: 'failure', text: 'Deployment failed for target box-two' } }),
      st('build-box6', 'pending'),
      ...Array.from({ length: 5 }, (_, i) => st(`beta-box${i}`, 'done')),
      st('prod-box1', 'done', { prod: true }),
      st('prod-box2', 'waiting', { prod: true, blocker: { kind: 'window', text: 'Waits for the working hours window', until: '2026-11-17T16:00:00Z' } }),
      ...Array.from({ length: 14 }, (_, i) => st(`prod-box${i + 3}`, 'pending', { prod: true })),
    ];
    const rows = stageRows(stages, 'prod-box1');
    expect(rows.map((r) => r.kind === 'stage' ? r.stage.name : `fold:${r.status}:${r.stages.length}`))
      .toEqual(['fold:done:5', 'build-box5', 'build-box6', 'fold:done:5', 'prod-box1', 'prod-box2', 'fold:pending:14']);
    expect(deployCounts({ stages, last: 'prod-box1' })).toEqual({ done: 11, total: 28, last: 'prod-box1' });
  });

  it('groups a long track by the first word of its stage names, and a short or flat one not at all', () => {
    const names = ['SharedShelves', 'build-a', 'build-b', 'build-c', 'beta-box0', 'beta-box1', 'prod-box1', 'prod-box2', 'prod-box3'];
    expect(trackGroups(names.map((n) => st(n, 'pending')))).toEqual([
      { label: 'SharedShelves', from: 0, size: 1 }, { label: 'build', from: 1, size: 3 }, { label: 'beta', from: 4, size: 2 }, { label: 'prod', from: 6, size: 3 },
    ]);
    expect(trackGroups(['a-1', 'b-1'].map((n) => st(n, 'done')))).toEqual([]);
    expect(trackGroups(Array.from({ length: 12 }, (_, i) => st(`env${i}`, 'done')))).toEqual([]);
  });

  it(`keeps a pipeline of fewer than FOLD_AT stages whole`, () => {
    const stages = [st('a', 'done'), ...Array.from({ length: FOLD_AT - 2 }, (_, i) => st(`p${i}`, 'pending'))];
    expect(stageRows(stages).every((r) => r.kind === 'stage')).toBe(true);
  });

  it('an approved review whose checks have not finished waits for them, and is ready once they pass', () => {
    const at = (checks: { passed: number; failed: number; pending: number }) => changeHeadline({
      provider: 'code', url: 'https://code.example/reviews/CR-1', label: 'CR-1', review: { state: 'approved', checks },
    } as ChangeSnapshot);
    expect(at({ passed: 3, failed: 0, pending: 4 })).toMatchObject({ tone: 'waiting', title: 'Approved', next: { person: false, text: 'Waits for its checks' } });
    expect(at({ passed: 7, failed: 0, pending: 0 })).toMatchObject({ tone: 'done', title: 'Approved', next: { text: 'Ready to merge' } });
    expect(at({ passed: 6, failed: 1, pending: 0 })).toMatchObject({ tone: 'blocked', title: 'Checks failed' });
    expect(reviewFacts({ state: 'approved', checks: { passed: 3, failed: 0, pending: 4 } })).toEqual(['4 of 7 checks not finished']);
  });

  it('says the review facts it has, leaving out the rest', () => {
    expect(reviewFacts({ state: 'open', revision: 1, approvals: { got: 0, need: 1 }, checks: { passed: 3, failed: 1, pending: 0 } }))
      .toEqual(['0/1 approvals', '1 of 4 checks failed']);
    expect(reviewFacts({ state: 'open', revision: 3, checks: { passed: 7, failed: 0, pending: 0 } })).toEqual(['7 checks passed', 'Revision 3']);
    expect(reviewFacts({ state: 'open' })).toEqual([]);
  });

  it('heads the card with where it stands, what holds it and who moves next', () => {
    const now = Date.parse('2026-11-17T09:00:00Z');
    const stuck = snapshot({ deploy: { pipeline: 'p', done: false, last: 'prod-box1', stages: [
      st('build-box2', 'blocked', { blocker: { kind: 'failure', text: 'Deployment failed for target box-two' } }),
      st('prod-box1', 'done'),
      st('prod-box2', 'waiting', { blocker: { kind: 'window', text: 'Waits for the working hours window', until: '2026-11-17T16:00:00Z' } }),
    ] } });
    expect(changeHeadline(stuck, now)).toEqual({
      tone: 'blocked', title: 'Stuck at build-box2', detail: 'Deployment failed for target box-two', stage: 'build-box2',
      next: { person: true, text: 'Needs someone to look' },
      also: [`prod-box2: Waits for the working hours window, opens ${stageTime('2026-11-17T16:00:00Z', now)} (in 7 h)`],
    });
    const baking = changeHeadline(snapshot(), now);
    expect(baking.title).toBe('Baking at prod-box1');
    expect(baking.next).toEqual({ person: false, text: 'Moves on by itself' });
    expect(changeHeadline(snapshot({ deploy: undefined, review: { state: 'open', approvals: { got: 0, need: 1 }, waitingOn: 'team approval needs 1' } }), now))
      .toEqual({ tone: 'waiting', title: 'Waiting for 1 more approval', also: [] });
    expect(changeHeadline(snapshot({ deploy: { pipeline: 'p', done: true, stages: [st('a', 'done'), st('b', 'done')] } }), now).title).toBe('Deployed to all 2 stages');
  });

  // A bare "Merged" would hide a pipeline read that failed, so every kind of deploy issue says why.
  it('says why a merged change shows no deploy, for every kind of issue', () => {
    const merged = { review: { state: 'merged' as const }, deploy: undefined };
    for (const code of ['none', 'signed-out', 'not-found', 'unreachable', 'failed'] as const) {
      const h = changeHeadline({ ...merged, deployIssue: { code, message: 'the reason' } });
      expect(h.title).toBe('Merged');
      expect(h.detail).toBe(code === 'none' ? 'No deploy found: the reason' : 'Could not read the deploy: the reason');
    }
    expect(changeHeadline(merged).detail).toBeUndefined();
  });
});

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
function props(node: Element): Record<string, (...args: any[]) => void> {
  const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))!;
  return (node as unknown as Record<string, Record<string, (...args: any[]) => void>>)[key];
}
const click = async (el: Element) => { await act(async () => { props(el).onClick({ preventDefault() {}, stopPropagation() {}, detail: 1, currentTarget: el }); }); };
const card = () => document.querySelector('[data-testid="change-card"]');

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(dom.window, { innerHeight: 800, innerWidth: 1280 });
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
});
/** The answers of the stage route, in order; the open card's read of the watcher's answer
 *  (GET /changes) answers `watcher`. */
let stageAnswers: unknown[] = [];
let watcher: { enabled: boolean; changes: ChangeSnapshot[] } = { enabled: true, changes: [] };
beforeEach(() => {
  stageAnswers = [];
  watcher = { enabled: true, changes: [] };
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => (String(path).endsWith('/changes') ? watcher : stageAnswers.shift()));
  apiPost.mockReset();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('the change pill and its card', () => {
  async function draw(snap = snapshot()) {
    await act(async () => { root.render(createElement(ChangePill, { tag: TAG, snap, taskId: 'task-1', inline: true })); });
    return document.querySelector(`[data-tag="${TAG}"]`)!;
  }

  it('reads its name, a dot in its tone and the words of where it is', async () => {
    const pill = await draw();
    expect(pill.textContent!.replace(/\s+/g, ' ').trim()).toBe('CR-1001 · prod-box1 baking');
    expect(pill.getAttribute('data-tone')).toBe('waiting');
    expect(pill.getAttribute('role')).toBe('button');
    expect(pill.querySelector('.tag-chip-change-dot')!.getAttribute('data-tone')).toBe('waiting');
    expect(pill.tagName).not.toBe('A');
  });

  it('opens the card instead of the link, with the review, the rows and the fold', async () => {
    const pill = await draw();
    await click(pill);
    const c = card()!;
    expect(c).not.toBeNull();
    expect(c.querySelector('[data-testid="change-card-state"]')!.textContent).toBe('Merged');
    expect(c.querySelector('[data-testid="change-card-facts"]')!.textContent).toContain('1/1 approvals');
    expect([...c.querySelectorAll('[data-testid="change-stage"]')].map((r) => r.getAttribute('data-stage'))).toEqual(['beta-box1', 'prod-box1', 'prod-box2']);
    const fold = c.querySelector('[data-testid="change-stage-fold"]')!;
    expect(fold.textContent).toContain('8 not reached');
    expect(c.querySelector('[data-testid="change-card-now"]')!.textContent).toContain('Baking at prod-box1');
    expect(c.querySelector('[data-testid="change-deploy-count"]')!.textContent).toBe('1 of 11 deployed');
    await click(fold);
    expect(c.querySelectorAll('[data-testid="change-stage"]')).toHaveLength(11);
    expect(c.querySelector('[data-testid="change-card-open"]')!.getAttribute('href')).toBe(URL_CR);
    expect(c.querySelector('[data-testid="change-card-open-pipeline"]')!.getAttribute('href')).toBe('https://pipelines.acme.dev/acme-deployer');
    expect(c.querySelector('[data-testid="change-card-read"]')!.textContent).toBe('Read 2 min ago');
  });

  it('opens a stage with its steps, read live, and says a timeout in words', async () => {
    stageAnswers.push({ detail: { stage: 'prod-box1', steps: [{ name: 'Integration Test', status: 'done', note: '6 passed', url: 'https://tests.acme.dev/1' }, { name: 'Bake Time', status: 'waiting' }], blockers: [{ kind: 'bake', text: '3 hours 20 minutes left' }] } });
    await click(await draw());
    const row = card()!.querySelector('[data-stage="prod-box1"] button')!;
    await click(row);
    expect(apiGet).toHaveBeenCalledWith('/api/tasks/task-1/changes/stage', { url: URL_CR, stage: 'prod-box1' }, expect.anything());
    await act(async () => { await Promise.resolve(); });
    const steps = [...card()!.querySelectorAll('[data-testid="change-stage-step"]')].map((s) => s.textContent);
    expect(steps).toEqual(['Integration Test6 passed', 'Bake Time']);
    expect(card()!.querySelector('.change-card-blocker')!.textContent).toContain('3 hours 20 minutes left');

    stageAnswers.push({ detail: null, error: 'timeout' });
    const other = card()!.querySelector('[data-stage="beta-box1"] button')!;
    await click(other);
    await act(async () => { await Promise.resolve(); });
    expect(card()!.querySelector('[data-testid="change-stage-error"]')!.textContent).toContain('did not answer in time');
  });

  it('takes the watcher\'s newer read when it opens: the task keeps only reads with news', async () => {
    const stored = snapshot();
    watcher = { enabled: true, changes: [{ ...stored, checkedAt: new Date(Date.now() - 5_000).toISOString() }] };
    await click(await draw(stored));
    await act(async () => { await Promise.resolve(); });
    expect(apiGet).toHaveBeenCalledWith('/api/tasks/task-1/changes', undefined, expect.anything());
    expect(card()!.querySelector('[data-testid="change-card-read"]')!.textContent).not.toBe('Read 2 min ago');
    // A later read that failed keeps the stored read time: its error still shows.
    await act(async () => { root.render(createElement(ChangePill, { tag: TAG, snap: { ...stored, error: { code: 'signed-out', message: 'Sign in again.' } }, taskId: 'task-1', inline: true })); });
    expect(card()!.querySelector('[data-testid="change-card-error"]')!.textContent).toContain('signed out');
  });

  it('says a pipeline read that failed above the last deploy it read', async () => {
    await click(await draw(snapshot({ deployIssue: { code: 'unreachable', message: 'the host did not answer' } })));
    expect(card()!.querySelector('[data-testid="change-card-deploy-issue"]')!.textContent).toBe('Could not read the deploy: the host did not answer. Below is the last deploy it read.');
    expect(card()!.querySelector('[data-testid="change-deploy"]')!.getAttribute('data-stale')).toBe('true');
  });

  it('shows the read error and what the read before found', async () => {
    await click(await draw(snapshot({ error: { code: 'signed-out', message: 'Sign in again.' } })));
    expect(card()!.querySelector('[data-testid="change-card-error"]')!.textContent).toContain('signed out');
    expect(card()!.querySelector('[data-testid="change-stages"]')).not.toBeNull();
  });
});
