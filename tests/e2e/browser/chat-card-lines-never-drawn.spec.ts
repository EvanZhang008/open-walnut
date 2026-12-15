/**
 * A thread's card lines are never drawn in a session chat (src/lib/card-tag.ts; the class guard of
 * every form is tests/lib/card-line-forms-guard.test.ts). A reply streams an opening line, its
 * words, its closing line and two merge lines, one of them a line the reader refuses (sent back by
 * the Stop hook): while it streams, after the turn, and once the saved row takes it over, no element
 * of the chat holds `<walnut-card`. The words around them keep their paragraphs.
 *
 * Hidden parts shown in place (experiment chat_hidden_parts) held off first: the developer switch is
 * held on and off; on, the lines are inside the "Hidden by Walnut" fold, closed.
 *
 * Then with it on (the switch that draws hidden lines on purpose): every run of thread lines Walnut
 * hid from a reply (card lines, a status block a session wrote with its wrapper tag, both mixed, and
 * the lines of a cards-only reply joined to the row) is ONE closed fold line where it was written,
 * that opens on a click to the lines as written and stays open over a rerender (2026-12-14: each line
 * stood bare, a pink line of its own). Closed, nothing of a tag, an id or a `|` shows: while it
 * streams, saved, and after a reload. And a status block the server kept (it holds a path the words
 * do not) is drawn as lines, its wrapper tag taken out by the server's split. The tasks line
 * (`<walnut-about .../>`) is never drawn bare either (2026-12-15: it stood raw between two closed card
 * lines): next to card lines it joins their closed line, alone it is one of its own.
 *
 * History and the WS are mocked (mock-session-harness.ts).
 */
import { test, expect, type Page } from '@playwright/test';
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness';
import { pinHiddenLines, serveRawReplies } from './hidden-lines-helpers';
import { splitInternalLines } from '../../../src/lib/internal-lines';
import { readAboutTag } from '../../../src/core/org/message-about';

test.describe.configure({ timeout: 120_000 });

/**
 * Where the pictures go: CARD_LINES_SHOTS, else the task's proof folder (a container's /tmp is gone
 * when its run ends), else the run's own test-results.
 */
const SHOTS = process.env.CARD_LINES_SHOTS
  ?? (process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/proof/card-lines` : 'test-results/card-lines-shots');

const at = (n: number) => new Date(Date.UTC(2026, 11, 10, 9, 0, n)).toISOString();
const BED = 'th-0a1b2c3d4e5f';
const SHED = 'th-1b2c3d4e5f60';
const POND = 'th-2c3d4e5f6071';
const OPEN = `<walnut-card open="${BED}"/>`;
const END = `<walnut-card thread="${BED}" state="answered" latest="beds dug"/>`;
const MERGE = `<walnut-card thread="${SHED}" merge="${BED}"/>`;
/** A merge that does not go alone: the reader refuses it and the Stop hook sends it back. */
const REFUSED = `<walnut-card thread="${POND}" merge="${BED}" title="Pond" summary="later"/>`;
const ROWS = [{ role: 'user', text: 'CL_ASK how are the beds?', timestamp: at(0), msgId: 'cl-u1' }];

async function pinSwitches(page: Page, showHiddenLines: boolean, hiddenParts = false) {
  await pinHiddenLines(page, showHiddenLines);
  // Config writes go nowhere (pinHiddenLines); the read is this handler's.
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { config: { experimental?: Record<string, boolean>; ui?: Record<string, unknown> } };
    body.config.experimental = { ...(body.config.experimental ?? {}), chat_hidden_parts: hiddenParts, every_experiment: false };
    // This handler answers first, so it pins the developer switch too (pinHiddenLines' own answer is never read).
    body.config.ui = { ...(body.config.ui ?? {}), show_hidden_lines: showHiddenLines };
    await route.fulfill({ response: res, json: body });
  });
}

/** Every element of the chat whose own text holds a card tag's start. */
const drawn = (page: Page) => page.locator('body').evaluate((root) => {
  const out: string[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if ((n.textContent ?? '').includes('<walnut-card')) out.push(n.parentElement?.outerHTML.slice(0, 200) ?? '');
  // A tag split across elements (a link inside it) still reads in an element's whole text.
  for (const el of root.querySelectorAll('*')) if ((el as HTMLElement).innerText?.includes('<walnut-card') && !el.querySelector('*:not(a, span)')) out.push(el.outerHTML.slice(0, 200));
  return out;
});

for (const showHiddenLines of [false, true]) {
  test(`a streamed reply's card lines are never drawn, while it streams and after the turn (developer switch ${showHiddenLines ? 'on' : 'off'})`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await pinSwitches(page, showHiddenLines);
    const rows: unknown[] = [...ROWS];
    await mockSession(page, rows, 'idle');
    const hist = await open(page);
    await waitForWs(page);
    await expect(hist).toContainText('CL_ASK', { timeout: 60_000 });
    await waitForStream(page);

    const send = (delta: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'cl-live' });
    const words = hist.locator('.markdown-body', { hasText: 'CL_WORDS' }).last();
    // Each step of the reply as it streams, a tag cut mid-way included.
    const steps = [`${OPEN.slice(0, 14)}`, `${OPEN.slice(14)}\nCL_WORDS the beds are dug.`, '\n\nCL_MORE the shed is next.\n', END.slice(0, 30), `${END.slice(30)}\n${MERGE}\n`, `${REFUSED}\n`];
    for (const [i, step] of steps.entries()) {
      await send(step);
      if (i >= 1) await expect(words).toBeVisible({ timeout: 30_000 });
      expect(await drawn(page), `after step ${i}`).toEqual([]);
    }
    await expect(words).toContainText('CL_MORE the shed is next.');
    // The words keep their two paragraphs: no empty block left where a line stood.
    await expect(words.locator('p')).toHaveCount(2);

    // The turn ends (the refused line sent back) and the saved row, as the server's parse gives it, takes over.
    rows.push({ role: 'assistant', timestamp: at(2), msgId: 'cl-live', text: 'CL_WORDS the beds are dug.\n\nCL_MORE the shed is next.', hidden: [OPEN, END, MERGE, REFUSED].join('\n') });
    await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
    await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
    await expect(hist.locator('[data-msg-index] .markdown-body', { hasText: 'CL_WORDS' }).first()).toBeVisible({ timeout: 30_000 });
    for (let n = 0; n < 4; n++) {
      expect(await drawn(page), `saved, look ${n}`).toEqual([]);
      await page.waitForTimeout(200);
    }
    await expect(hist.getByTestId('hidden-mark')).toHaveCount(0);
    await expect(hist.getByTestId('hidden-lines-fold')).toHaveCount(showHiddenLines ? 1 : 0);
    if (showHiddenLines) await expect(hist.getByTestId('hidden-lines-fold')).toHaveAttribute('data-open', 'false');
    await page.screenshot({ path: `${SHOTS}/card-lines-${showHiddenLines ? 'dev' : 'plain'}.png`, clip: (await hist.boundingBox())! }).catch(() => {});
    expect(errors).toEqual([]);
  });
}

// ── Hidden parts shown (experiment chat_hidden_parts on) ──
const WRAP = ['<walnut-turn-status>', '</walnut-turn-status>'];
const S_SEED = `${BED}: waiting | the seed order is placed | known`;
const S_HEDGE = `${SHED}: waiting | the hedge waits for rain | known`;
const BLOCK = [WRAP[0], S_SEED, S_HEDGE, WRAP[1]];
/** A cards-only reply after the turn's Stop refusal: its lines join the row before it (history-parse.ts). */
const JOINED = [`<walnut-card thread="${SHED}" merge="${BED}"/>`, `<walnut-card thread="${BED}" state="waiting" title="Seed order"/>`];
const RF_WORDS = 'RF_WORDS the beds are dug.\n\nRF_MORE the shed is next.';
const SIX = 'Walnut hid 6 thread lines';

/** Text of the chat a reader sees: no tag start, thread id or field bar of a thread line in it. */
const bare = (page: Page) => page.locator('.session-history').evaluate((el) => {
  const text = (el as HTMLElement).innerText;
  return ['<walnut-', '</walnut-', 'th-', '| known'].filter((t) => text.includes(t));
});

/** What a reply's content holds, in order: its words' blocks, each hidden mark, each run of thread lines (its fold line). */
const sequence = (reply: ReturnType<Page['locator']>) => reply.locator('.session-msg-content').evaluate((el) => {
  const out: string[] = [];
  for (const child of el.children) {
    if (child.matches('[data-testid="hidden-marks"]')) for (const m of child.querySelectorAll('[data-testid="hidden-mark"]')) out.push(`mark:${m.textContent}`);
    else if (child.matches('[data-testid="hidden-thread-run"]')) out.push(`threads:${child.querySelector('.tool-run-label')?.textContent ?? ''}`);
    else if (child.matches('.markdown-body')) out.push(`words:${(child.textContent ?? '').trim().slice(0, 12)}`);
  }
  return out;
});

async function openOn(page: Page, rows: unknown[], written: Record<string, string>, showHiddenLines = true) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await pinSwitches(page, showHiddenLines, true);
  await mockSession(page, rows, 'idle');
  await serveRawReplies(page, rows, written);
  const hist = await open(page);
  await waitForWs(page);
  await expect(hist).toContainText('RF_ASK', { timeout: 60_000 });
  return { hist, errors };
}

test('on: a status block with its wrapper and the card lines of a joined reply are one closed line that opens to them, kept open over a rerender', async ({ page }) => {
  const rows: unknown[] = [
    { role: 'user', text: 'RF_ASK how are the beds?', timestamp: at(0), msgId: 'rf-u1' },
    { role: 'assistant', text: RF_WORDS, timestamp: at(1), msgId: 'rf-1', hidden: [...BLOCK, ...JOINED].join('\n') },
  ];
  const { hist, errors } = await openOn(page, rows, { 'rf-1': `${RF_WORDS}\n\n${BLOCK.join('\n')}` });
  const reply = hist.locator('.session-msg', { hasText: 'RF_WORDS' });
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  // One line, after the words, where the block was written; the joined lines are in it, not a second line.
  await expect.poll(() => sequence(reply)).toEqual(['words:RF_WORDS the', `threads:${SIX}`]);
  const fold = reply.getByTestId('hidden-thread-fold');
  await expect(fold).toHaveAttribute('data-open', 'false');
  await expect(reply.getByTestId('hidden-mark')).toHaveCount(0);
  expect(await bare(page)).toEqual([]);
  await expect(hist.getByTestId('hidden-lines-fold')).toHaveCount(0);
  await reply.screenshot({ path: `${SHOTS}/thread-run-mixed-closed.png` }).catch(() => {});

  // A click opens it to the lines as written, each a line of its own.
  await fold.locator('.tool-run-toggle').click();
  await expect(fold).toHaveAttribute('data-open', 'true');
  await expect(fold.getByTestId('hidden-mark')).toHaveText([...BLOCK, ...JOINED]);
  await expect(fold.getByTestId('hidden-about')).toContainText('about its threads');
  await reply.screenshot({ path: `${SHOTS}/thread-run-open.png` }).catch(() => {});

  // A new row and the chat's read again: the row is drawn again, the line stays open.
  rows.push({ role: 'user', text: 'RF_ASK2 and the shed?', timestamp: at(3), msgId: 'rf-u2' });
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  await expect(hist).toContainText('RF_ASK2', { timeout: 30_000 });
  for (let n = 0; n < 3; n++) {
    await expect(reply.getByTestId('hidden-thread-fold')).toHaveAttribute('data-open', 'true');
    await page.waitForTimeout(200);
  }

  // After a reload: closed again, as every disclosure starts, and nothing bare.
  await page.reload();
  await expect(hist).toContainText('RF_ASK2', { timeout: 60_000 });
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  await expect(reply.getByTestId('hidden-thread-fold')).toHaveAttribute('data-open', 'false');
  expect(await bare(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('on: a reply streaming a status block, then a cards-only reply: never a bare thread line, one closed line once saved', async ({ page }) => {
  const rows: unknown[] = [{ role: 'user', text: 'RF_ASK where do the threads stand?', timestamp: at(0), msgId: 'rf-u1' }];
  const written: Record<string, string> = {};
  const { hist, errors } = await openOn(page, rows, written, false);
  await waitForStream(page);
  const send = (delta: string, msgId = 'rf-live') => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId });
  const live = hist.locator('.session-msg', { hasText: 'RF_LIVE' });
  const steps = ['RF_LIVE the beds are dug. The shed is next.\n\n', '<walnut-turn-st', 'atus>\n', `${S_SEED}\n`, S_HEDGE.slice(0, 20), `${S_HEDGE.slice(20)}\n`, `${WRAP[1]}\n`];
  for (const [i, step] of steps.entries()) {
    await send(step);
    if (i === 0) await expect(live).toBeVisible({ timeout: 30_000 });
    expect(await bare(page), `after step ${i}`).toEqual([]);
  }
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1);
  await expect(live.getByTestId('hidden-thread-fold').locator('.tool-run-label')).toHaveText('Walnut hid 4 thread lines');
  // The cards-only reply after the Stop refusal streams as a row of its own: its lines are a closed line too.
  for (const line of JOINED) {
    await send(`${line}\n`, 'rf-live-2');
    expect(await bare(page), line).toEqual([]);
  }

  // The turn ends: the saved row holds the block and the joined lines, one closed line of six.
  written['rf-live'] = `RF_LIVE the beds are dug. The shed is next.\n\n${BLOCK.join('\n')}`;
  rows.push({ role: 'assistant', timestamp: at(2), msgId: 'rf-live', text: 'RF_LIVE the beds are dug. The shed is next.', hidden: [...BLOCK, ...JOINED].join('\n') });
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  const saved = hist.locator('[data-msg-index] .session-msg', { hasText: 'RF_LIVE' });
  await expect(saved).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => sequence(saved), { timeout: 30_000 }).toEqual(['words:RF_LIVE the ', `threads:${SIX}`]);
  for (let n = 0; n < 4; n++) {
    expect(await bare(page), `saved, look ${n}`).toEqual([]);
    await page.waitForTimeout(200);
  }
  expect(errors).toEqual([]);
});

for (const hiddenParts of [false, true]) {
  test(`a status block the server keeps is drawn as lines, its wrapper tag never drawn (hidden parts ${hiddenParts ? 'on' : 'off'})`, async ({ page }) => {
    // It holds a path the words do not: the keep rule leaves it in the reply; the server's split takes the wrapper out.
    const S_PATH = `${BED}: done | the seed list is saved to /srv/garden/seeds.txt | known`;
    const raw = `RF_KEPT the seed list is saved. The hedge is cut.\n\n${[WRAP[0], S_PATH, S_HEDGE, WRAP[1]].join('\n')}`;
    const served = splitInternalLines(raw);
    expect(served.text).not.toContain('<walnut-');
    const rows: unknown[] = [
      { role: 'user', text: 'RF_ASK where is the seed list?', timestamp: at(0), msgId: 'rf-u1' },
      { role: 'assistant', text: served.text, timestamp: at(1), msgId: 'rf-kept', ...(served.hidden ? { hidden: served.hidden } : {}) },
    ];
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await pinSwitches(page, false, hiddenParts);
    await mockSession(page, rows, 'idle');
    await serveRawReplies(page, rows, { 'rf-kept': raw });
    const hist = await open(page);
    await waitForWs(page);
    const reply = hist.locator('.session-msg', { hasText: 'RF_KEPT' });
    await expect(reply).toBeVisible({ timeout: 60_000 });
    // Each kept line on a line of its own, never run together into one paragraph, and no tag.
    const words = reply.locator('.markdown-body', { hasText: 'seeds.txt' });
    await expect(words).toBeVisible();
    expect(await words.evaluate((el) => (el as HTMLElement).innerText)).toContain(`${S_PATH}\n${S_HEDGE}`);
    const text = await reply.evaluate((el) => (el as HTMLElement).innerText);
    expect(text).not.toContain('<walnut-');
    expect(text).not.toContain('</walnut-');
    // With hidden parts shown, the wrapper's two lines are the reply's one closed line, after its words.
    if (hiddenParts) await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
    else await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(0);
    await reply.screenshot({ path: `${SHOTS}/kept-block-lines-${hiddenParts ? 'hidden-on' : 'plain'}.png` }).catch(() => {});
    expect(errors).toEqual([]);
  });
}

// 2026-12-15: a reply's tasks line stood raw between two closed card lines, and raw after a reply of one sentence.
test('on: the tasks line is never drawn bare: with card lines it is in the reply\'s one closed line, alone it is that line', async ({ page }) => {
  const NEXT = `<walnut-card thread="${SHED}" state="working" latest="the shed door is primed"/>`;
  const ABOUT = '<walnut-about tasks="tk-garden-1"/>';
  const raws: Record<string, string> = {
    'rf-cards': [OPEN, 'RF_CARDS the beds are dug.', `<walnut-card thread="${BED}" state="working" latest="seeds next"/>`, ABOUT, NEXT].join('\n'),
    'rf-one': ['RF_ONE the hedge is cut.', ABOUT].join('\n'),
  };
  // Each row as the stored history serves it: the server's split, its tasks line read off (history-parse.ts).
  const rowOf = (msgId: string, n: number) => {
    const served = splitInternalLines(raws[msgId]);
    const about = readAboutTag(served.text);
    return { role: 'assistant', text: about.text, timestamp: at(n), msgId, about: about.ids, aboutTagged: about.tagged, ...(served.hidden ? { hidden: served.hidden } : {}) };
  };
  const rows: unknown[] = [
    { role: 'user', text: 'RF_ASK how are the beds?', timestamp: at(0), msgId: 'rf-u1' }, rowOf('rf-cards', 1),
    { role: 'user', text: 'RF_ASK2 and the hedge?', timestamp: at(2), msgId: 'rf-u2' }, rowOf('rf-one', 3),
  ];
  const { hist, errors } = await openOn(page, rows, raws);
  const cards = hist.locator('.session-msg', { hasText: 'RF_CARDS' });
  const one = hist.locator('.session-msg', { hasText: 'RF_ONE' });
  // The opening line before the words and the three lines after them: one closed line, after the words.
  await expect.poll(() => sequence(cards), { timeout: 30_000 }).toEqual(['words:RF_CARDS the', 'threads:Walnut hid 3 thread lines and 1 task line']);
  await expect.poll(() => sequence(one)).toEqual(['words:RF_ONE the h', 'threads:Walnut hid 1 task line']);
  await expect(hist.getByTestId('hidden-mark')).toHaveCount(0);
  expect(await bare(page)).toEqual([]);
  await expect(hist).not.toContainText('walnut-about');
  await cards.screenshot({ path: `${SHOTS}/about-cards-closed.png` }).catch(() => {});
  await one.screenshot({ path: `${SHOTS}/about-one-closed.png` }).catch(() => {});

  // Opened, the closed line shows its lines as written, in the order written, and says what each kind is.
  const last = cards.getByTestId('hidden-thread-fold');
  await last.locator('.tool-run-toggle').click();
  await expect(last.getByTestId('hidden-mark')).toHaveText([OPEN, `<walnut-card thread="${BED}" state="working" latest="seeds next"/>`, ABOUT, NEXT]);
  await expect(last.getByTestId('hidden-about')).toContainText('card lines');
  await expect(last.getByTestId('hidden-about')).toContainText('the line that names the tasks the reply is about');
  const alone = one.getByTestId('hidden-thread-fold');
  await alone.locator('.tool-run-toggle').click();
  await expect(alone.getByTestId('hidden-mark')).toHaveText([ABOUT]);
  await expect(alone.getByTestId('hidden-about')).not.toContainText('card lines');
  await cards.screenshot({ path: `${SHOTS}/about-cards-open.png` }).catch(() => {});
  await one.screenshot({ path: `${SHOTS}/about-one-open.png` }).catch(() => {});
  expect(errors).toEqual([]);
});
