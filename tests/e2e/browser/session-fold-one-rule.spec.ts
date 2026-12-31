/**
 * Consecutive fold rows with no words between them are ONE row, whatever steps,
 * row kinds or turn boundaries sit between them (web/src/components/sessions/fold-rows.ts).
 *
 * Back-to-back fold rows between two answers read as separate pieces of work, so
 * they must combine. In the combined line "failed" counts calls only; error lines
 * are counted as "errors".
 * The first fixture mixes notices, commands and errors: a trigger
 * notice, four commands with one failed, the no-action line (a turn with a failure
 * is "open"), a re-check notice, twenty API error lines, one more command, the
 * answer. The second puts every step kind the timeline draws between two answers,
 * across a turn boundary, so a kind the rule misses splits the row.
 *
 * History and the WS are mocked (mock-session-harness.ts).
 */
import { test, expect, type Locator } from '@playwright/test';
import { MOCK_SESSION_ID as SID, injectEvent, mockSession, open, setMockStream, streamTools, waitForStream, waitForWs } from './mock-session-harness';

const SHOTS = process.env.FOLD_SHOTS ?? '/tmp/fold-combine';

// A cold fixture boot on a loaded machine takes most of the default 30 s.
test.describe.configure({ timeout: 120_000 });
const TAG = '<walnut-turn status="agent-ack"/>';

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const bash = (id: string, command: string, fail = false) => ({
  name: 'Bash', toolUseId: id, input: { command }, result: fail ? 'Error: exit 1' : 'ok', ...(fail ? { isError: true } : {}),
});
const notice = (from: string, body: string) => `<walnut-message kind="notification" from="${from}" title="${body}">\n${body}\n</walnut-message>`;
const trigger = (from: string, body: string) => `<walnut-message kind="trigger" from="${from}">\n${body}\n</walnut-message>`;
const peer = (from: string, body: string) => `<walnut-message kind="peer-note" from="${from}">\n${body}\n</walnut-message>`;
const sys = (variant: 'error' | 'info' | 'compact', text: string, n: number) => ({ role: 'system', systemVariant: variant, text, timestamp: at(n) });

/** Notices, commands and error lines between two answers, across a turn boundary. */
const reported = (() => {
  let n = 0;
  const rows: Record<string, unknown>[] = [
    { role: 'user', text: 'OR_ASK please keep checking the oven timer', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_A the oven timer is still running; a check runs every 10 minutes.', timestamp: at(n++) },
    { role: 'user', text: notice('Trigger: sample-oven-timer', 'The check found the timer still running'), timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('r1', 'sample-check --status')], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('r2', 'sample-check --timer', true)], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('r3', 'sample-check --timer --fixed')], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('r4', 'sample-check --trigger')], timestamp: at(n++) },
    { role: 'assistant', text: TAG, timestamp: at(n++) },
    { role: 'user', text: trigger('Walnut: re-check', 'Is what you asked still open?'), timestamp: at(n++) },
  ];
  for (let k = 0; k < 20; k++) rows.push(sys('error', k % 3 === 2 ? 'API error: Request timed out.' : 'API error: 502 upstream unavailable', n++));
  rows.push(
    { role: 'assistant', text: '', tools: [bash('r5', 'sample-check --timer --fixed')], timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_B the oven timer is still running; the sample check works.', timestamp: at(n++) },
  );
  return rows;
})();

/** Every step kind between two answers, an open turn into an answered one. */
const everyKind = (() => {
  let n = 100;
  return [
    { role: 'user', text: 'OR_ASK2 run the whole round', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_C started.', timestamp: at(n++) },
    // An open turn: a peer note, reasoning alone, a command, a failed one, a send,
    // injected context, one error line, one info line, a run of system lines.
    { role: 'user', text: peer('Docs lead [aaaaaaaa]', 'The review is done.'), timestamp: at(n++) },
    { role: 'assistant', text: '', thinking: 'Look at the review first.', timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('k1', 'sample-review --read')], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('k2', 'sample-review --apply', true)], timestamp: at(n++) },
    sys('error', 'API error: Request timed out.', n++),
    { role: 'assistant', text: '', tools: [{ name: 'Skill', toolUseId: 'k3', input: { skill: 'sample-notes' }, result: 'Launching skill: sample-notes' }], timestamp: at(n++) },
    { role: 'user', injected: true, text: 'Base directory for this skill: /home/sample/.claude/skills/sample-notes\n\n# sample-notes\n\nWrite them short.', timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [{ ...bash('k4', `walnut tools call task_send '{"to":"pw-task-fold","title":"Review applied","text":"review applied"}'`), result: 'Message queued for pw-task-fold. Accepted for delivery, not a completed reply. Do NOT resend.' }], timestamp: at(n++) },
    sys('info', 'Retrying the turn after an upstream error.', n++),
    // The row a compaction leaves, as history and the live stream write it (COMPACTED_MESSAGE).
    sys('compact', 'Context compacted', n++),
    sys('error', 'API error: 502 upstream unavailable', n++),
    { role: 'assistant', text: TAG, timestamp: at(n++) },
    // An answered turn a notice started: everything before its answer.
    { role: 'user', text: notice('Walnut', 'A subtask finished'), timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('k5', 'sample-review --verify', true)], timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_D the round is done.', timestamp: at(n++) },
  ];
})();

/** The rows the reader sees between the row holding `from` and the one holding
 *  `to` (each top-level row wrapper; nothing inside an opened fold). */
async function rowsBetween(hist: Locator, from: string, to: string): Promise<string[]> {
  return hist.evaluate((el, [a, b]) => {
    const rows = [...el.querySelectorAll('[data-msg-index], [data-turn-fold-index]')]
      .filter((n) => !n.parentElement?.closest('[data-msg-index], [data-turn-fold-index], .process-fold-body'));
    const text = (n: Element) => (n.textContent ?? '').replace(/\s+/g, ' ').trim();
    const i = rows.findIndex((n) => text(n).includes(a));
    const j = rows.findIndex((n) => text(n).includes(b));
    // A fold's line read without how long the turn worked (session-worked-for.spec.ts pins that).
    const steps = (n: Element) => { const c = n.cloneNode(true) as Element; c.querySelectorAll('[data-testid="turn-fold-lead"]').forEach((x) => x.remove()); return text(c); };
    return rows.slice(i + 1, j < 0 ? rows.length : j).map(steps);
  }, [from, to] as const);
}

for (const [name, history, a, b, phrase] of [
  ['notices, commands and errors', reported, 'OR_ANSWER_A', 'OR_ANSWER_B', /^Received 2 messages · Ran 5 tools\s*1 failed · 20 errors/],
  ['every step kind', everyKind, 'OR_ANSWER_C', 'OR_ANSWER_D', /^Context compacted · Received 2 messages · Sent 1 · Ran 4 tools · 1 notice\s*2 failed · 2 errors/],
] as const) {
  test(`${name}: the steps between two answers are one fold row`, async ({ page }) => {
    await mockSession(page, history, 'idle');
    const hist = await open(page);
    await expect(hist).toContainText(b, { timeout: 60000 });
    const between = await rowsBetween(hist, a, b);
    expect(between).toHaveLength(1);
    // A send's task is named once the task list has loaded (it may land after the history).
    await expect.poll(async () => (await rowsBetween(hist, a, b))[0]).toMatch(phrase);
    await hist.locator('.session-msg', { hasText: b }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${name.replace(/\s+/g, '-')}.png`, clip: (await hist.boundingBox())! }).catch(() => {});

    // Opened, every step is inside, the failed ones and the error lines included.
    const fold = hist.locator('[data-testid="turn-fold"]', { has: page.locator('.tool-run-toggle .tool-run-label', { hasText: phrase.source.match(/^\^([^\\]+?)\\s/)![1] }) });
    await fold.locator(':scope > .tool-run-toggle').click();
    await expect(fold).toHaveAttribute('data-open', 'true');
    // The commands are rows of the one list, the failed one red.
    await expect(fold.locator('.process-fold-body .chat-tool-block-bash')).toHaveCount(name === 'every step kind' ? 3 : 5);
    await expect(fold.locator('.process-fold-body .chat-tool-block-bash.chat-tool-block-error')).toHaveCount(name === 'every step kind' ? 2 : 1);
    // Inside the open fold, the lines of a run of runtime rows are rows of the one list like
    // every other step, so a compaction reads as its own line, not as a run label
    // ("Context compacted · 2 more", fold-steps.ts systemRunLabel).
    if (name === 'every step kind') {
      await expect(fold.locator('.process-fold-body .session-system-line', { hasText: 'Context compacted' })).toHaveCount(1);
      await expect(fold.locator('.process-fold-body')).not.toContainText('2 more');
    } else await expect(fold).toContainText('20 errors');
  });
}

/** The fold headers the reader sees, top-level, in order (an opened fold's own
 *  members excluded): two in a row with nothing visible between them is the split. */
async function foldHeadersAround(hist: Locator, from: string, to: string): Promise<string[]> {
  return hist.evaluate((el, [a, b]) => {
    const textNode = (needle: string) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent?.includes(needle)) return n;
      return null;
    };
    const start = textNode(a);
    const end = textNode(b);
    if (!start || !end) return [`missing ${start ? b : a}`];
    const follows = (x: Node, y: Node) => (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    return [...el.querySelectorAll('.tool-run-toggle')]
      .filter((t) => follows(start, t) && follows(t, end))
      .filter((t) => !t.parentElement?.closest('[data-open="true"]'))
      // The line's steps, without how long the turn worked (session-worked-for.spec.ts pins that).
      .map((t) => { const c = t.cloneNode(true) as Element; c.querySelector('[data-testid="turn-fold-lead"]')?.remove(); return (c.textContent ?? '').replace(/\s+/g, ' ').trim(); });
  }, [from, to] as const);
}

// The notes Walnut puts in front of a person's next message are messages received
// too, so they join the fold of the steps before them: one row.
test('the notes in front of a person\'s message join the fold of the steps before it', async ({ page }) => {
  let n = 400;
  const moved = '<walnut-message kind="notification" from="Walnut" outcome="moved">\nThis task moved to Sample project.\n</walnut-message>';
  const org = '<walnut-message kind="notification" from="Walnut" outcome="org-update">\nThe team changed.\n</walnut-message>';
  const history = [
    { role: 'user', text: 'OR_ASK4 go', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_F the first part is done.', timestamp: at(n++) },
    { role: 'user', text: peer('Docs lead [aaaaaaaa]', 'The review is done.'), timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('n1', 'sample-review --read')], timestamp: at(n++) },
    { role: 'assistant', text: TAG, timestamp: at(n++) },
    { role: 'user', text: `${moved}\n\n${org}\n\nOR_PERSON please draft the notes`, timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_G drafted.', timestamp: at(n++) },
  ];
  await mockSession(page, history, 'idle');
  const hist = await open(page);
  await expect(hist).toContainText('OR_ANSWER_G', { timeout: 60000 });
  await expect.poll(() => foldHeadersAround(hist, 'OR_ANSWER_F', 'OR_PERSON'))
    .toEqual([expect.stringMatching(/^Received 3 messages · Ran 1 tool/)]);
  // The person's words stay their bubble, and the notes are inside the one fold.
  await expect(hist.locator('[data-msg-index]', { hasText: 'OR_PERSON' }).filter({ hasText: 'The team changed' })).toHaveCount(0);
  const fold = hist.locator('[data-testid="turn-fold"]', { has: page.locator('.tool-run-toggle', { hasText: 'Received 3 messages' }) });
  await fold.locator(':scope > .tool-run-toggle').click();
  await expect(fold).toContainText('The team changed');
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-rider-joins-fold.png`, clip: (await hist.boundingBox())! }).catch(() => {});
});

test('words still split the stretch, and a question to the person stays out', async ({ page }) => {
  let n = 300;
  const history = [
    { role: 'user', text: 'OR_ASK3 go', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_E first part done.', timestamp: at(n++) },
    { role: 'user', text: notice('Walnut', 'A check ran'), timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('w1', 'sample-a', true)], timestamp: at(n++) },
    { role: 'assistant', text: 'OR_WORDS halfway there.', tools: [bash('w2', 'sample-b')], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('w3', 'sample-c')], timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [{ name: 'AskUserQuestion', toolUseId: 'w4', input: { questions: [{ question: 'OR_QUESTION which one?', options: [{ label: 'A' }, { label: 'B' }] }] } }], timestamp: at(n++) },
  ];
  await mockSession(page, history, 'idle');
  const hist = await open(page);
  await expect(hist).toContainText('OR_WORDS', { timeout: 60000 });
  const before = await rowsBetween(hist, 'OR_ANSWER_E', 'OR_WORDS');
  expect(before).toHaveLength(1);
  expect(before[0]).toMatch(/^Received 1 message · Ran 1 tool\s*1 failed/);
  // The question is not a step: its row (a run that asked it) stays its own, after the words.
  const after = await rowsBetween(hist, 'OR_WORDS', 'sample-unreachable');
  expect(after).toEqual([expect.stringMatching(/asked a question/)]);
});

test('a fold of sends names the tasks they went to, also when only the answer says it', async ({ page }) => {
  let n = 400;
  const history = [
    { role: 'user', text: 'OR_ASK4 tell both teams', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_F on it.', timestamp: at(n++) },
    { role: 'user', text: notice('Walnut', 'A new ask'), timestamp: at(n++) },
    // Arguments built in a subshell: only the answer (cut short) names the target.
    { role: 'assistant', text: '', tools: [{ ...bash('s1', `walnut tools call task_send "$(python3 -c 'import json;print(json.dumps({"to":X}))')" | cut -c1-60`), result: 'Message delivered on this host to pw-task-fo' }], timestamp: at(n++) },
    // A loop over two tasks: one call, two sends.
    { role: 'assistant', text: '', tools: [{ ...bash('s2', `for id in pw-task-fold pw-task-rider; do walnut tools call task_send "{\\"to\\":\\"$id\\",\\"title\\":\\"Heads up\\"}"; done`), result: 'Message delivered on this host to pw-task-fold\nMessage delivered on this host to pw-task-rider' }], timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_G both told.', timestamp: at(n++) },
  ];
  await mockSession(page, history, 'idle');
  const hist = await open(page);
  await expect(hist).toContainText('OR_ANSWER_G', { timeout: 60000 });
  const between = await rowsBetween(hist, 'OR_ANSWER_F', 'OR_ANSWER_G');
  expect(between).toHaveLength(1);
  await expect.poll(async () => (await rowsBetween(hist, 'OR_ANSWER_F', 'OR_ANSWER_G'))[0])
    .toMatch(/^Received 1 message · Sent 3/);
  const fold = hist.locator('[data-testid="turn-fold"]', { hasText: 'Sent 3' });
  await fold.locator(':scope > .tool-run-toggle').click();
  // Opened: each send card names its task, never "another session".
  const cards = fold.locator('.provenance-card[data-envelope-kind="outbound"]');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('Turn fold fixture task');
  // A loop's send says how many tasks it went to; opened, it names each one, a pill each
  // (a pill per task in the closed card could make it two lines tall).
  await expect(cards.nth(1).locator('.op-card-to')).toContainText(/To\s*2 tasks/);
  await cards.nth(1).locator('.op-card-main').click();
  await expect(cards.nth(1).locator('.op-card-recipients a.task-link')).toHaveText(['Turn fold fixture task', 'Rider fixture task']);
  for (let i = 0; i < 2; i++) await expect(cards.nth(i)).not.toContainText('another session');
  await hist.locator('.session-msg', { hasText: 'OR_ANSWER_G' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-named-sends.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  // The loop's open card holds a link per task.
  await expect(cards.nth(1).locator('a.task-link')).toHaveCount(2);
});

test('a run with a call still going joins the fold before it (the lead\'s live tail)', async ({ page }) => {
  let n = 500;
  const history = [
    { role: 'user', text: 'OR_ASK5 keep going', timestamp: at(n++) },
    { role: 'assistant', text: 'OR_ANSWER_H working.', timestamp: at(n++) },
    { role: 'user', text: notice('Walnut', 'A check ran'), timestamp: at(n++) },
    { role: 'assistant', text: '', tools: [bash('t1', 'sample-a'), bash('t2', 'sample-b')], timestamp: at(n++) },
    // Its last command has no result yet: before, this run sat as its own row.
    { role: 'assistant', text: '', tools: [bash('t3', 'sample-c'), bash('t4', 'sample-d'), { name: 'Bash', toolUseId: 't5', input: { command: 'sample-still-going' } }], timestamp: at(n++) },
  ];
  await mockSession(page, history, 'idle');
  const hist = await open(page);
  await expect(hist).toContainText('OR_ANSWER_H', { timeout: 60000 });
  await expect.poll(async () => rowsBetween(hist, 'OR_ANSWER_H', 'OR_NOTHING_AFTER'))
    .toEqual([expect.stringMatching(/^Received 1 message · Ran 5 tools/)]);
});

// Which of a turn's words stay open: an answer (laid out, or marked by the agent) stays whatever comes after it, a line
// said on the way to a call folds with the steps around it; the same while it runs, once it is saved, and after a reload.
test('an answer before more work stays open, a line on the way folds, live and after a reload', async ({ page }) => {
  const MARK = '<walnut-answer>';
  const turn = [
    { id: 'or-w1', text: 'OR_WAY1 Reading the bed list.' },
    { id: 'or-w2', text: 'OR_TABLE The seeds by bed:\n\n| Bed | Seed |\n|---|---|\n| North | beans |\n| South | peas |' },
    { id: 'or-w3', text: 'OR_WAY2 Now the labels.' },
    { id: 'or-w4', text: 'OR_MARKED Plant the beans first, the north bed is dry.', marked: true },
  ];
  const last = 'OR_LAST The list is saved.';
  const history: Record<string, unknown>[] = [{ role: 'user', text: 'OR_ASK6 which seed goes where?', timestamp: at(600), msgId: 'or-u6' }];
  await mockSession(page, history, 'running', { blocks: [], isStreaming: true });
  const hist = await open(page);
  await waitForWs(page);
  await waitForStream(page);
  await expect(hist).toContainText('OR_ASK6', { timeout: 60000 });
  const say = (text: string, msgId: string) => injectEvent(page, 'session:text-delta', { sessionId: SID, delta: text, msgId });
  for (const w of turn) {
    await say(w.marked ? `${MARK}\n${w.text}` : w.text, w.id);
    await streamTools(page, [[`${w.id}-t`, `echo ${w.id}`, 'ok', w.id]]);
  }
  await say(last, 'or-w5');
  await expect(hist).toContainText('OR_LAST', { timeout: 10000 });

  /** The turn from top to bottom: each shut row of steps (a fold, or a lone run of calls; not the developer's
   *  line of what Walnut hid from a reply), and each of its words outside one. */
  const drawn = () => hist.evaluate((el) => {
    const STEPS = '[data-testid="turn-fold"], [data-testid="step-group-fold"], .tool-run-row';
    const out: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.parentElement?.closest(STEPS)) continue;
      if (n instanceof HTMLElement) { if (n.matches(STEPS) && !/^Hidden by Walnut/.test((n.textContent ?? '').trim())) out.push('steps'); continue; }
      const word = /OR_(?:WAY\d|TABLE|MARKED|LAST)/.exec(n.textContent ?? '')?.[0];
      if (word && n.parentElement?.offsetParent) out.push(word);
    }
    return out;
  });
  const want = ['steps', 'OR_TABLE', 'steps', 'OR_MARKED', 'steps', 'OR_LAST'];
  const check = async (when: string) => {
    await expect.poll(drawn, { message: when, timeout: 15000 }).toEqual(want);
    await expect(hist, when).not.toContainText('walnut-answer');
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-words-${when}.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  };
  await check('live');

  turn.forEach((w, i) => history.push({
    role: 'assistant', text: w.text, msgId: w.id, timestamp: at(601 + i), tools: [bash(`${w.id}-t`, `echo ${w.id}`)], ...(w.marked ? { hidden: MARK } : {}),
  }));
  history.push({ role: 'assistant', text: last, msgId: 'or-w5', timestamp: at(610) });
  await setMockStream(page, { blocks: [], isStreaming: false });
  await injectEvent(page, 'session:result', { sessionId: SID, result: 'done', isError: false });
  await injectEvent(page, 'session:batch-completed', { sessionId: SID, count: 1 });
  await expect(hist.locator('[data-msg-index]', { hasText: 'OR_LAST' })).toHaveCount(1, { timeout: 15000 });
  await check('saved');

  await page.addInitScript(() => { (window as unknown as { __mockStreamNow: unknown }).__mockStreamNow = { blocks: [], isStreaming: false }; });
  await page.reload();
  await expect(hist).toContainText('OR_LAST', { timeout: 60000 });
  await check('reloaded');
});
