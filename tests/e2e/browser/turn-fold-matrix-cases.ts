/**
 * Shared fixtures and the `run()` driver of the turn-fold matrix. The plain half is in
 * turn-fold-matrix.spec.ts, the Conversation Mode half in turn-fold-matrix-conversation.spec.ts.
 * Not a spec: it holds no test.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { mockSession, open, waitForWs, waitForStream, injectEvent, setMockStream, MOCK_SESSION_ID } from './mock-session-harness';

export const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
export type Row = Record<string, unknown>;
type Block = Record<string, unknown>;

/** One step: its saved row, and the stream blocks a live turn drew for it. */
export interface Step { row: Row; blocks: Block[] }

// Tasks of the fixture, so the card names them.
const TARGETS = ['pw-task-001', 'pw-task-vscode', 'pw-task-tags'];
const loopSend = `for f in ${TARGETS.map((t) => `/tmp/mx/go_${t}.json`).join(' ')}; do walnut tools call task_send @$f 2>&1 | head -1; done`;
const loopResult = TARGETS.map((t) => `Message delivered on this host to ${t}`).join('\n');
export const notice = (k: number) => `<walnut-message kind="notification" from="Walnut" about="Sample canary [c82${k}]" about-task="eeee555${k}" outcome="waiting" note="automated Walnut status notice">\nYour subtask set itself to WAITING.\n</walnut-message>`;

function toolStep(k: number, name: string, input: Record<string, unknown>, result = 'ok'): Step {
  const id = `mx-t${k}`;
  return {
    row: { role: 'assistant', text: '', msgId: `mx-m${k}`, timestamp: at(20 + k), tools: [{ name, toolUseId: id, input, result }] },
    blocks: [{ type: 'tool_call', toolUseId: id, name, input, status: 'done', result, msgId: `mx-m${k}` }],
  };
}

export const KINDS: Record<string, (k: number) => Step> = {
  command: (k) => toolStep(k, 'Bash', { command: `sample-cmd --step ${k}` }),
  read: (k) => toolStep(k, 'Read', { file_path: `/tmp/mx/file-${k}.ts` }, 'line one\nline two'),
  edit: (k) => toolStep(k, 'Edit', { file_path: `/tmp/mx/file-${k}.ts`, old_string: 'one', new_string: 'two' }, 'The file was edited'),
  thinking: (k) => ({
    row: { role: 'assistant', text: '', thinking: `MX_THINK_${k} weighing the next step.`, msgId: `mx-m${k}`, timestamp: at(20 + k) },
    blocks: [{ type: 'thinking', content: `MX_THINK_${k} weighing the next step.`, msgId: `mx-m${k}` }],
  }),
  words: (k) => ({
    row: { role: 'assistant', text: `MX_WORDS_${k} Checking the build next.`, msgId: `mx-m${k}`, timestamp: at(20 + k) },
    blocks: [{ type: 'text', content: `MX_WORDS_${k} Checking the build next.`, msgId: `mx-m${k}` }],
  }),
  send: (k) => toolStep(k, 'Bash', { command: `walnut tools call task_send '{"to":"pw-task-001","title":"MX_SEND_${k} go ahead","text":"Go ahead with the plan."}'` }, 'Message delivered on this host to pw-task-001'),
  'send-several': (k) => toolStep(k, 'Bash', { command: loopSend }, loopResult),
  received: (k) => ({
    row: { role: 'user', text: notice(k), timestamp: at(20 + k), msgId: `queue-n${k}`, walnutMessageId: `sn-${k}` },
    blocks: [],
  }),
  // A line the runtime wrote mid-turn (a retry notice): a step like any other.
  notice: (k) => ({
    row: { role: 'system', systemVariant: 'info', text: `MX_NOTE_${k} Retrying after an upstream error.`, msgId: `mx-m${k}`, timestamp: at(20 + k) },
    blocks: [{ type: 'system', variant: 'info', message: `MX_NOTE_${k} Retrying after an upstream error.`, uuid: `mx-m${k}` }],
  }),
  op: (k) => toolStep(k, 'mcp__walnut__thread_update', { thread_id: `th-${k}`, state: 'working', title: `MX_OP_${k} thread` }, '{"ok":true}'),
  subagent: (k) => toolStep(k, 'Agent', { description: `MX_AGENT_${k} look around`, prompt: 'Look around the repo.', subagent_type: 'Explore' }, 'Nothing odd.'),
};

/** The step sets: each kind twice (a run of one kind) and once (a lone step: 2026-11-12,
 *  the user: "event one shoudol be collpesed", "to keep ti simple clean"), every kind
 *  mixed, and mixed kinds that end on a received notice. */
export const SETS: Record<string, string[]> = {
  ...Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, [kind, kind]])),
  ...Object.fromEntries(Object.keys(KINDS).map((kind) => [`one ${kind}`, [kind]])),
  mixed: ['command', 'received', 'edit', 'send-several', 'thinking', 'words', 'notice', 'op', 'read', 'send', 'subagent'],
  'ends-on-notice': ['command', 'command', 'send-several', 'received'],
};

export const PRIOR: Row[] = [
  { role: 'user', text: 'MX_PRIOR_ASK an earlier question', timestamp: at(0), msgId: 'mx-u0' },
  { role: 'assistant', text: 'MX_PRIOR_ANSWER an earlier answer.', timestamp: at(5), msgId: 'mx-a0' },
];
export const ASK: Row = { role: 'user', text: 'MX_ASK please do the work', timestamp: at(10), msgId: 'mx-u1' };
export const FINAL: Row = { role: 'assistant', text: 'MX_FINAL all done.', timestamp: at(90), msgId: 'mx-fin' };

export function build(set: string[]) {
  const steps = set.map((kind, i) => KINDS[kind](i + 1));
  return { rows: steps.map((s) => s.row), blocks: steps.flatMap((s) => s.blocks) };
}

/** A question asked earlier (its anchor on the session record): Conversation Mode is on,
 *  and the question's exchange folds to its label line above the turn. */
export const QUESTION: Row[] = [
  { role: 'user', text: 'MX_SIDE what does the earlier answer mean?', timestamp: at(6), msgId: 'mx-q1' },
  { role: 'assistant', text: 'MX_SIDE_ANSWER it means this.', timestamp: at(7), msgId: 'mx-q1a' },
];
export const QUESTION_RECORD = { threadAnchors: [{ msgId: 'mx-q1', parent: 'mx-a0', quote: { exact: 'an earlier answer' }, source: 'selection', at: at(6) }] };

/** The history's top-level rows in order: what the reader scrolls past. */
async function topRows(history: Locator) {
  return history.evaluate((h) => {
    // The panel's own status line under the history ("Claude Code is working… 4s") is not a row of the turn.
    const sel = '[data-msg-index], .session-live-row > *:not(.session-working-row), .session-msg-bare, [data-testid="turn-fold"]';
    return Array.from(h.querySelectorAll(sel))
      .filter((e) => !e.parentElement?.closest(sel) && (e as HTMLElement).offsetParent !== null)
      .map((e) => {
        const r = e.getBoundingClientRect();
        // The turn's fold sits in a wrapper row of its own.
        const testid = e.getAttribute('data-testid') ?? (e.querySelector(':scope > [data-testid="turn-fold"]') ? 'turn-fold' : '');
        // innerText reads empty while WebKit has not laid the row out for text yet; its words are the same.
        const words = (e as HTMLElement).innerText || e.textContent || '';
        return { testid, cls: e.className.toString(), text: words.replace(/\s+/g, ' ').trim().slice(0, 160), height: Math.round(r.height) };
      })
      .filter((r) => r.height > 0);
  });
}

/** The step rows inside the open fold, each still closed: every full-width row button
 *  (a call's header, a run's line, a card, reasoning, folded words) not inside another row. */
async function foldStepRows(fold: Locator) {
  return fold.evaluate((f) => {
    const body = f.querySelector(':scope > .process-fold-body') as HTMLElement | null;
    if (!body) return [];
    const width = body.getBoundingClientRect().width;
    return Array.from(body.querySelectorAll('button, [role="button"], .provenance-card, .session-system-line'))
      .filter((e) => (e as HTMLElement).offsetParent !== null && e.getBoundingClientRect().width > width * 0.6)
      .filter((e) => !e.parentElement?.closest('button, [role="button"], .provenance-card, .session-system-line'))
      .map((e) => ({ cls: e.className.toString(), text: (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 120), height: Math.round(e.getBoundingClientRect().height) }));
  });
}

/** Two lines of 14 px text with the row's padding. */
const TWO_LINES = 60;
export const PLACEHOLDER = /\$[A-Za-z_{(]/;

/** Between the person's words and the final answer: ONE row, the turn's fold, whatever
 *  and however many the steps are. Returns whether it is the turn's fold. */
async function expectOneFold(history: Locator, label: string, opened = false): Promise<boolean> {
  const rows = await topRows(history);
  const ask = rows.findIndex((r) => r.text.includes('MX_ASK'));
  expect(ask, `${label}: the person's words are on screen\n${JSON.stringify(rows, null, 1)}`).toBeGreaterThanOrEqual(0);
  const fin = rows.findIndex((r) => r.text.includes('MX_FINAL'));
  const between = rows.slice(ask + 1, fin < 0 ? undefined : fin);
  expect(between.length, `${label}: one row between the words and the answer\n${JSON.stringify(between, null, 1)}`).toBe(1);
  const isFold = between[0]!.testid === 'turn-fold';
  // An open fold is as tall as its steps: its own line and each step are checked in foldStepRows.
  const tall = between.filter((r) => r.height > TWO_LINES && !(isFold && opened));
  expect(tall, `${label}: rows taller than two lines`).toEqual([]);
  expect(between.map((r) => r.text).join('\n'), `${label}: a shell placeholder on screen`).not.toMatch(PLACEHOLDER);
  // After the answer the turn is over: no step of it is drawn again below it.
  if (fin >= 0) expect(rows.slice(fin + 1).filter((r) => r.testid === 'turn-fold' || /sample-cmd|MX_/.test(r.text)), `${label}: a step after the answer`).toEqual([]);
  return isFold;
}

/** Every shut row (a turn's fold, a run) draws its line and nothing under it, running or not:
 *  the step it is on shows only once the reader opens it (2026-11-14, the user: "Even not
 *  showing the currently working command, below collpes, if people need people cna click intop"). */
export async function expectShutRowsLineOnly(history: Locator, label: string) {
  const extra = await history.evaluate((h) => Array.from(h.querySelectorAll('.tool-run-row'))
    .filter((row) => row.querySelector(':scope > .tool-run-toggle[aria-expanded="false"]'))
    .flatMap((row) => Array.from(row.children).filter((c) => !c.classList.contains('tool-run-toggle'))
      .map((c) => `${row.getAttribute('data-testid') ?? 'run'}: ${(c as HTMLElement).innerText.slice(0, 80)}`)));
  expect(extra, `${label}: something drawn under a shut row`).toEqual([]);
}

export async function checkBothWays(page: Page, history: Locator, label: string, _set: string[]) {
  await expectShutRowsLineOnly(history, label);
  const isFold = await expectOneFold(history, `${label}, folded`);
  // A run of calls, or one step alone, is the turn's fold too, never a row of its own.
  expect(isFold, `${label}: the row between the words and the answer is the turn's fold`).toBe(true);
  const fold = history.locator('[data-testid="turn-fold"]').last();
  await fold.locator(':scope > .tool-run-toggle').click();
  await expect(fold.locator(':scope > .process-fold-body')).toBeVisible();
  await page.waitForTimeout(200);
  await expectOneFold(history, `${label}, opened`, true);
  const steps = await foldStepRows(fold);
  expect(steps.length, `${label}: the open fold lists its steps\n${JSON.stringify(steps, null, 1)}`).toBeGreaterThan(0);
  expect(steps.filter((s) => s.height > TWO_LINES), `${label}: open fold rows taller than two lines`).toEqual([]);
  // A step drawn twice (its live block beside its saved row) shows the same line twice.
  const texts = steps.map((s) => s.text).filter((t) => /MX_|sample-cmd|file-\d|go_/.test(t));
  expect(texts.filter((t, k) => texts.indexOf(t) !== k), `${label}: a step drawn twice`).toEqual([]);
  expect(steps.map((s) => s.text).join('\n'), `${label}: a shell placeholder in the open fold`).not.toMatch(PLACEHOLDER);
  await fold.locator(':scope > .tool-run-toggle').click();
  await expect(fold.locator(':scope > .process-fold-body')).toHaveCount(0);
}

// stream-only: nothing of the turn is saved yet, every step so far is the stream's (a
// received message is a saved row, so that state has none).
type State = 'saved' | 'live' | 'opened-mid-turn' | 'just-ended' | 'notice-cut-in' | 'stream-only';
export const STATES: State[] = ['saved', 'live', 'opened-mid-turn', 'just-ended', 'notice-cut-in', 'stream-only'];

export async function run(page: Page, set: string[], state: State, conv: boolean) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.message}\n${e.stack ?? ''}`));
  // A render error the panel's boundary caught reaches only the console.
  page.on('console', (m) => { if (m.type() === 'error' && /error-boundary|\[react\]|Error:/.test(m.text())) errors.push(m.text()); });
  const { rows, blocks } = build(set);
  const live = { type: 'tool_call', toolUseId: 'mx-live', name: 'Bash', input: { command: 'sample-cmd --last' }, status: 'calling' };
  const before = conv ? [...PRIOR, ...QUESTION] : PRIOR;
  const messages: Row[] = state === 'saved' ? [...before, ASK, ...rows, FINAL]
    : state === 'stream-only' ? [...before, ASK]
    : state === 'notice-cut-in' ? [...before, ASK, ...rows, { role: 'user', text: notice(9), timestamp: at(80), msgId: 'queue-n9', walnutMessageId: 'sn-9' }]
      : [...before, ASK, ...rows];
  // A running turn's stream says so from the start; 'live' and 'notice-cut-in' have history
  // caught up with every step so far, and the next call comes in after the panel opened.
  const stream = state === 'opened-mid-turn' || state === 'just-ended' || state === 'stream-only' ? { blocks: [...blocks, live], isStreaming: true }
    : state === 'live' || state === 'notice-cut-in' ? { blocks: [], isStreaming: true } : undefined;
  await mockSession(page, messages, state === 'saved' ? 'idle' : 'running', stream, conv ? QUESTION_RECORD : {});
  const history = await open(page);
  await waitForWs(page);
  await expect(history).toContainText('MX_ASK', { timeout: 15000 }).catch((e) => { throw new Error(`${e.message}\npage errors:\n${errors.join('\n')}`); });
  // Conversation Mode: the question's exchange is its label line.
  if (conv) await expect(history.locator('[data-thread-fold]')).toHaveCount(1, { timeout: 10000 });
  if (state === 'live' || state === 'notice-cut-in') {
    // Sent once the panel holds the stream: on a busy machine an event sent before it subscribed is lost.
    await waitForStream(page);
    await page.waitForTimeout(300);
    await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: 'mx-live', input: { command: 'sample-cmd --last' } });
    // The new call is in the shut fold, not under it: open it to see it came in, then shut it.
    const live = history.locator('[data-testid="turn-fold"]').last();
    await live.locator(':scope > .tool-run-toggle').click();
    await expect(live.locator(':scope > .process-fold-body')).toContainText('sample-cmd --last', { timeout: 10000 });
    await live.locator(':scope > .tool-run-toggle').click();
    await expect(live).toHaveAttribute('data-open', 'false');
  }
  if (state === 'just-ended') {
    await expect(history.locator('[data-testid="turn-fold"]')).toHaveCount(1, { timeout: 10000 });
    messages.push({ role: 'assistant', text: '', msgId: 'mx-mlast', timestamp: at(85), tools: [{ name: 'Bash', toolUseId: 'mx-live', input: { command: 'sample-cmd --last' }, result: 'ok' }] }, FINAL);
    await setMockStream(page, { blocks: [], isStreaming: false });
    await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, toolUseId: 'mx-live', result: 'ok' });
    await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
    await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  }
  if (state === 'saved' || state === 'just-ended') await expect(history).toContainText('MX_FINAL', { timeout: 10000 });
  await page.waitForTimeout(800);
  const drawn = state === 'stream-only' ? set.filter((k) => k !== 'received') : set;
  await checkBothWays(page, history, `${set.join('+')} / ${state}${conv ? ' / conversation mode' : ''}`, state === 'saved' ? drawn : [...drawn, 'command']);
  expect(errors, 'no page errors').toEqual([]);
}
