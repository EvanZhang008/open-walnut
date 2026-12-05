/**
 * Hidden parts shown in session chats (experiment chat_hidden_parts; 2026-12-05, the user,
 * translated: an experiment he can turn on that shows the hidden things in the right place, in a
 * special colour, so he can test; off for everyone by default).
 *
 * On: the lines Walnut hides from a reply stand where the session wrote them, in the hidden-mark
 * colour, in a saved reply and in one still being written; the reply's words and what a copy takes
 * are unchanged, and the "Hidden by Walnut" fold is not drawn. Off: the chat is as before and no
 * raw read is made.
 *
 * History and the WS are mocked (mock-session-harness.ts). The chat's own read gets rows as the
 * server's parse gives them (words in `text`, the lines taken out in `hidden`); the raw read
 * (`raw=1`) gets each reply whole in `rawText`, as src/web/routes/raw-text-json.ts serves it.
 */
import { test, expect, type Page } from '@playwright/test';
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness';
import { pinHiddenLines } from './hidden-lines-helpers';

const SHOTS = process.env.HIDDEN_PARTS_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? '/tmp'}/shots`;

test.describe.configure({ timeout: 120_000 });

const at = (n: number) => new Date(Date.UTC(2026, 11, 5, 16, 27, n)).toISOString();
const OPEN_A = '<walnut-card open="th-5eb5fa81b1fd"/>';
const END_A = '<walnut-card thread="th-5eb5fa81b1fd" state="answered" latest="the line is at the reply\'s end"/>';
const OPEN_B = '<walnut-card open="th-9c41d07ab2e3"/>';
const END_B = '<walnut-card thread="th-9c41d07ab2e3" state="working"/>';
const ABOUT = '<walnut-about tasks="mvm0n3bu-6910"/>';
const ACK = '<walnut-turn status="agent-ack"/>';

const WORDS_1 = 'HP_ONE the line is the last line of the reply.\n\n- it shows only in the raw view';
const WORDS_2A = 'HP_TWO_A first thread.';
const WORDS_2B = 'HP_TWO_B second thread.';
const WORDS_3 = 'HP_THREE no raw copy of this one.';

/** The rows as the chat's own read gets them, and each reply as written. */
const ROWS = [
  { role: 'user', text: 'HP_ASK where is the line?', timestamp: at(0), msgId: 'hp-u1', hints: [
    { kind: 'threads', text: 'HP_HINT_THREADS this message is in thread th-5eb5fa81b1fd.' },
    { kind: 'rich-output', text: 'HP_HINT_RICH rich output mode is on:\nmarkdown first, then the rest.' },
  ] },
  { role: 'assistant', timestamp: at(1), msgId: 'hp-1', text: WORDS_1, hidden: `${OPEN_A}\n${END_A}`, about: ['mvm0n3bu-6910'], aboutTagged: true },
  { role: 'user', text: 'HP_ASK2 and two threads?', timestamp: at(2) },
  { role: 'assistant', timestamp: at(3), msgId: 'hp-2', text: `${WORDS_2A}\n\n${WORDS_2B}`, hidden: `${OPEN_A}\n${END_A}\n${OPEN_B}\n${END_B}` },
  { role: 'user', text: 'HP_ASK3 an older one?', timestamp: at(4) },
  // The raw read holds no written copy of this reply: its hidden lines go after its words.
  { role: 'assistant', timestamp: at(5), msgId: 'hp-3', text: WORDS_3, hidden: 'FOR_USER_STATE: answered' },
  { role: 'user', text: 'HP_ASK4 thanks', timestamp: at(6) },
];
const WRITTEN: Record<string, string> = {
  'hp-1': [OPEN_A, WORDS_1, END_A, ABOUT].join('\n'),
  'hp-2': [OPEN_A, WORDS_2A, END_A, '', OPEN_B, WORDS_2B, END_B].join('\n'),
};

/** The experiment's switch as this page reads it; its config writes go nowhere. */
async function pinExperiment(page: Page, on: boolean, showHiddenLines = true) {
  await pinHiddenLines(page, showHiddenLines);
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { config: { experimental?: Record<string, boolean> } };
    body.config.experimental = { ...(body.config.experimental ?? {}), chat_hidden_parts: on };
    await route.fulfill({ response: res, json: body });
  });
}

/** `written`: each reply as the raw read gives it, this test's own copy; `hold`: a raw read waits for it. */
async function openChat(page: Page, rows: unknown[] = ROWS, written: Record<string, string> = { ...WRITTEN }, hold: { wait?: Promise<void> } = {}) {
  const errors: string[] = [];
  const rawReads: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockSession(page, rows, 'idle');
  // The raw read: the same rows, each reply whole in `rawText` where one is written down here.
  await page.route(`**/api/sessions/${MOCK_SESSION_ID}/history**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('raw') !== '1') return route.fallback();
    rawReads.push(url.search);
    await hold.wait;
    const tail = Number(url.searchParams.get('tail') ?? rows.length);
    const messages = (rows as { msgId?: string }[]).slice(-tail).map((r) => (r.msgId && written[r.msgId] ? { ...r, rawText: written[r.msgId] } : r));
    await route.fulfill({ json: { messages, cursor: rows.length, delta: false } });
  });
  const hist = await open(page);
  await waitForWs(page);
  await expect(hist).toContainText('HP_ASK', { timeout: 60_000 });
  return { hist, errors, rawReads };
}

/** What a reply's content holds, in order: its words' blocks and each hidden line. */
const sequence = (reply: ReturnType<Page['locator']>) => reply.locator('.session-msg-content').evaluate((el) => {
  const out: string[] = [];
  for (const child of el.children) {
    if (child.matches('[data-testid="hidden-marks"]')) for (const m of child.querySelectorAll('[data-testid="hidden-mark"]')) out.push(`mark:${m.textContent}`);
    else if (child.matches('.markdown-body')) out.push(`words:${(child.textContent ?? '').trim().slice(0, 12)}`);
  }
  return out;
});

test('on: a saved reply shows its hidden lines where they were written, in the hidden-mark colour', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist, errors, rawReads } = await openChat(page);
  const one = hist.locator('.session-msg', { hasText: 'HP_ONE' });
  await expect(one.getByTestId('hidden-mark')).toHaveCount(3, { timeout: 30_000 });
  expect(await sequence(one)).toEqual([`mark:${OPEN_A}`, 'words:HP_ONE the l', `mark:${END_A}`, `mark:${ABOUT}`]);

  // One colour for every hidden line, on its own tint, as wide as its words (never the column).
  const mark = one.getByTestId('hidden-mark').first();
  const look = await mark.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { color: cs.color, tinted: cs.backgroundColor !== 'rgba(0, 0, 0, 0)', radius: cs.borderRadius, width: el.getBoundingClientRect().width, column: el.parentElement!.getBoundingClientRect().width };
  });
  expect(look.color).toBe('rgb(166, 43, 145)');
  expect(look.tinted).toBe(true);
  expect(look.radius).toBe('8px');
  expect(look.width).toBeLessThan(look.column);
  for (const m of await one.getByTestId('hidden-mark').all()) {
    expect(await m.evaluate((el) => getComputedStyle(el).color)).toBe(look.color);
  }
  // The thread id in a card line opens its thread, as in the fold: a control, not plain text.
  await expect(one.getByTestId('hidden-card-id').first()).toHaveText('th-5eb5fa81b1fd');

  // The words are the reply's words alone, and the fold of the developer switch is not drawn too.
  await expect(one.locator('.markdown-body')).not.toContainText('walnut-card');
  await expect(hist.getByTestId('hidden-lines-fold')).toHaveCount(0);
  // One raw read for the chat, of exactly its rows: no turn window on top of the tail.
  expect(rawReads).toHaveLength(1);
  expect(new URLSearchParams(rawReads[0]).get('turns')).toBe('0');
  expect(new URLSearchParams(rawReads[0]).get('tail')).toBe(String(ROWS.length));
  await one.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-parts-on.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('on: a reply for two threads keeps each line between the words it was written between', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist } = await openChat(page);
  const two = hist.locator('.session-msg', { hasText: 'HP_TWO_A' });
  await expect(two.getByTestId('hidden-mark')).toHaveCount(4, { timeout: 30_000 });
  await expect.poll(() => sequence(two)).toEqual([`mark:${OPEN_A}`, 'words:HP_TWO_A fir', `mark:${END_A}`, `mark:${OPEN_B}`, 'words:HP_TWO_B sec', `mark:${END_B}`]);
});

test('on: a reply the raw read holds no written copy of shows its hidden lines after its words', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist } = await openChat(page);
  const three = hist.locator('.session-msg', { hasText: 'HP_THREE' });
  await expect(three.getByTestId('hidden-mark')).toHaveCount(1, { timeout: 30_000 });
  expect(await sequence(three)).toEqual(['words:HP_THREE no ', 'mark:FOR_USER_STATE: answered']);
});

test('on: the hints Walnut sent with his message are one line under his bubble that opens to them', async ({ page }) => {
  await pinExperiment(page, true);
  // A chat that fits its column: the timeline follows its own bottom, and a click on a row it
  // scrolled away from lands on another.
  const { hist, errors } = await openChat(page, ROWS.slice(0, 2));
  const fold = hist.getByTestId('hidden-hints-fold');
  await expect(fold).toHaveCount(1, { timeout: 30_000 });
  await expect(fold).toHaveAttribute('data-open', 'false');
  // The chat's own fold line, in the hidden-mark colour: how many, and which kinds.
  await expect(fold.locator('.tool-run-label')).toHaveText('Walnut added 2 hints');
  await expect(fold.locator('.process-fold-after')).toHaveText('threads, rich-output');
  expect(await fold.locator('.tool-run-label').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  await expect(hist).not.toContainText('HP_HINT_THREADS');
  // It ends at his bubble's right edge and sits under it.
  const bubble = hist.locator('.session-msg-user', { hasText: 'HP_ASK where' });
  // Both boxes in one read: the timeline may still be settling its scroll between two.
  const edges = () => bubble.evaluate((b) => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
    return { b: box(b), f: box(b.closest('.session-history')!.querySelector('[data-testid="hidden-hints"]')!) };
  });
  // In a column with room the kinds read whole: they cut only where the line would not fit.
  expect(await fold.locator('.process-fold-after').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  let e = await edges();
  expect(Math.abs((e.b.x + e.b.width) - (e.f.x + e.f.width))).toBeLessThanOrEqual(2);
  expect(e.f.y).toBeGreaterThanOrEqual(e.b.y + e.b.height);
  await page.screenshot({ path: `${SHOTS}/hidden-hints-closed.png`, clip: (await hist.boundingBox())! }).catch(() => {});

  await fold.getByRole('button', { name: /Walnut added 2 hints/ }).click();
  await expect(fold).toHaveAttribute('data-open', 'true');
  // Each hint whole, as the model received it: one item per hint, its line break kept.
  const marks = fold.getByTestId('hidden-mark');
  await expect(marks).toHaveCount(2);
  await expect(marks.nth(0)).toHaveText('Walnut (threads): HP_HINT_THREADS this message is in thread th-5eb5fa81b1fd.');
  await expect(marks.nth(1)).toHaveText('Walnut (rich-output): HP_HINT_RICH rich output mode is on:\nmarkdown first, then the rest.');
  e = await edges();
  expect(Math.abs((e.b.x + e.b.width) - (e.f.x + e.f.width))).toBeLessThanOrEqual(2);
  const markRight = await marks.nth(1).evaluate((el) => el.getBoundingClientRect().right);
  expect(Math.abs((e.b.x + e.b.width) - markRight)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: `${SHOTS}/hidden-hints-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  await fold.getByRole('button', { name: /Walnut added 2 hints/ }).click();
  await expect(fold.getByTestId('hidden-mark')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('on: copying a reply takes its words, never a hidden line', async ({ page }) => {
  // What the page writes to the clipboard is recorded: no engine has to grant a read of it.
  await page.addInitScript(() => {
    const w = window as unknown as { __copied: string[] };
    w.__copied = [];
    const clip = navigator.clipboard;
    if (clip) clip.writeText = async (t: string) => { w.__copied.push(t); };
  });
  await pinExperiment(page, true);
  // The reply is the chat's last: its copy row is on screen (the timeline follows its own bottom).
  const { hist } = await openChat(page, ROWS.slice(0, 2));
  const one = hist.locator('.session-msg', { hasText: 'HP_ONE' });
  await expect(one.getByTestId('hidden-mark')).toHaveCount(3, { timeout: 30_000 });
  await one.locator('.markdown-body').first().hover();
  await one.locator('.msg-copy-btn', { hasText: 'MD' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.at(-1))).toBe(WORDS_1);
});

test('on: a reply still being written shows a hidden line where it stands, and keeps it when the turn ends', async ({ page }) => {
  await pinExperiment(page, true);
  const rows = [...ROWS];
  const written = { ...WRITTEN };
  const hold: { wait?: Promise<void> } = {};
  const { hist, errors } = await openChat(page, rows, written, hold);
  await waitForStream(page);
  const send = (delta: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'hp-live' });
  await send(`${OPEN_B}\nHP_LIVE the answer `);
  const live = hist.locator('.session-msg', { hasText: 'HP_LIVE' });
  await expect(live.getByTestId('hidden-mark')).toHaveCount(1, { timeout: 30_000 });
  expect(await sequence(live)).toEqual([`mark:${OPEN_B}`, 'words:HP_LIVE the ']);
  await send('goes on.\n');
  await expect(live.locator('.markdown-body')).toContainText('goes on.');
  // The words' own element is the same one after hidden lines arrive below them.
  await live.locator('.markdown-body').first().evaluate((el) => { (el as HTMLElement).dataset.kept = 'yes'; });
  await send(`${END_B}\n${ACK}\n`);
  await expect(live.getByTestId('hidden-mark')).toHaveCount(3);
  expect(await sequence(live)).toEqual([`mark:${OPEN_B}`, 'words:HP_LIVE the ', `mark:${END_B}`, `mark:${ACK}`]);
  await expect(live.locator('.markdown-body[data-kept="yes"]')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/hidden-parts-live.png`, clip: (await hist.boundingBox())! }).catch(() => {});

  // The turn ends: the saved row takes the reply over. The raw read for it is held back: the
  // lines stay where they stood while it streamed, never first after the words and then in place.
  let release = () => {};
  hold.wait = new Promise<void>((r) => { release = r; });
  written['hp-live'] = [OPEN_B, 'HP_LIVE the answer goes on.', END_B, ACK].join('\n');
  rows.push({ role: 'assistant', timestamp: at(9), msgId: 'hp-live', text: `HP_LIVE the answer goes on.\n${ACK}`, hidden: `${OPEN_B}\n${END_B}` } as never);
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  const saved = hist.locator('.session-msg', { hasText: 'HP_LIVE' });
  await expect(saved).toHaveCount(1, { timeout: 30_000 });
  await expect(hist.locator('[data-msg-index] .session-msg', { hasText: 'HP_LIVE' })).toHaveCount(1, { timeout: 30_000 });
  const inPlace = [`mark:${OPEN_B}`, 'words:HP_LIVE the ', `mark:${END_B}`, `mark:${ACK}`];
  for (let n = 0; n < 6; n++) {
    expect(await sequence(saved)).toEqual(inPlace);
    await page.waitForTimeout(200);
  }
  await expect(saved.locator('.markdown-body[data-kept="yes"]')).toHaveCount(1);
  release();
  await page.waitForTimeout(600);
  expect(await sequence(saved)).toEqual(inPlace);
  expect(errors).toEqual([]);
});

test('on: a line still being written is never drawn as hidden; a hidden line shows once it is whole', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist, errors } = await openChat(page, [...ROWS]);
  await waitForStream(page);
  const send = (delta: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'hp-part' });
  const live = hist.locator('.session-msg', { hasText: 'HP_PART' });
  const marks = live.getByTestId('hidden-mark');
  // Each step: the words on screen, then no mark at all (a mark that flashed would still be there).
  const step = async (delta: string, words: string) => {
    await send(delta);
    await expect(live.locator('.markdown-body').last()).toContainText(words);
    await page.waitForTimeout(150);
    await expect(marks).toHaveCount(0);
  };
  await step('HP_PART one thing. Another thing.\n', 'Another thing.');
  // The start of a tag, of an html line, a rule, a list's first item: held back or words, never a mark.
  await step('<', 'Another thing.');
  await step('b>HP_BOLD</b> goes on.\n', 'HP_BOLD');
  await step('\n---\n', 'HP_BOLD');
  await step('\nThreads:\n- HP_ITEM first point of a list\n', 'HP_BOLD');
  await step('- second point\n\nHP_AFTER the list.\n', 'HP_AFTER');
  await expect(live).toContainText('HP_ITEM first point of a list');
  await step('<walnut-ca', 'HP_AFTER');
  // Once it reads as a card line it is one, shown as far as it is written (never among the words)...
  await send('rd thread="th-9c41d07ab2e3" sta');
  await expect(marks).toHaveText(['<walnut-card thread="th-9c41d07ab2e3" sta']);
  // ...and whole at its place when it ends.
  await send('te="working"/>');
  await expect(marks).toHaveText([END_B]);
  await expect(live.locator('.markdown-body', { hasText: 'walnut-card' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('on: a line the server rewrote (a picture path on a remote host) is never drawn as a hidden line', async ({ page }) => {
  await pinExperiment(page, true);
  const shown = 'HP_PATHS saved the notes:\n\n```\n/mirror/s1/a.txt\n/mirror/s1/b.txt\n```\n\nAll good.';
  const rows = [
    ...ROWS.slice(0, 2),
    { role: 'user', text: 'HP_ASK7 where are they?', timestamp: at(2) },
    { role: 'assistant', timestamp: at(3), msgId: 'hp-paths', text: shown, hidden: END_B },
  ];
  const { hist, errors } = await openChat(page, rows, { ...WRITTEN, 'hp-paths': `${shown.replaceAll('/mirror/s1/', '/tmp/notes/')}\n${END_B}` });
  const reply = hist.locator('.session-msg', { hasText: 'HP_PATHS' });
  await expect(reply.getByTestId('hidden-mark')).toHaveText([END_B], { timeout: 30_000 });
  // The words are one block, its code block whole, with the paths the row shows.
  expect(await sequence(reply)).toEqual(['words:HP_PATHS sav', `mark:${END_B}`]);
  await expect(reply.locator('.markdown-body pre')).toHaveCount(1);
  await expect(reply.locator('.markdown-body pre')).toContainText('/mirror/s1/b.txt');
  await expect(reply).not.toContainText('/tmp/notes/');
  await expect(reply.locator('.markdown-body')).toContainText('All good.');
  expect(errors).toEqual([]);
});

test('on: a reply sent back for its language is one line above its rewrite that opens to it', async ({ page }) => {
  await pinExperiment(page, true);
  const held = 'HP_HELD the deploy went out at ten.\nThe check passed.';
  const rows = [
    ...ROWS.slice(0, 2),
    { role: 'user', text: 'HP_ASK6 and the deploy?', timestamp: at(2) },
    // As the server's parse gives the rewrite: the reply sent back in `sentBack`, and first in `hidden`.
    { role: 'assistant', timestamp: at(3), msgId: 'hp-rw', text: 'HP_REWRITE the rewritten answer.', sentBack: held, hidden: `${held}\n${END_B}` },
  ];
  const { hist, errors } = await openChat(page, rows, { ...WRITTEN, 'hp-rw': ['HP_REWRITE the rewritten answer.', END_B].join('\n') });
  const reply = hist.locator('.session-msg', { hasText: 'HP_REWRITE' });
  const fold = reply.getByTestId('hidden-sent-back-fold');
  await expect(fold).toHaveAttribute('data-open', 'false', { timeout: 30_000 });
  await expect(fold.locator('.tool-run-label')).toHaveText('Reply sent back');
  await expect(fold.locator('.process-fold-after')).toHaveText('\u00b7 not in your language');
  expect(await fold.locator('.process-fold-after').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  // Closed, none of its words show; the reply's own hidden line stands after its words, once.
  await expect(hist).not.toContainText('HP_HELD');
  await expect(reply.getByTestId('hidden-mark')).toHaveText([END_B]);
  // The line stands above the rewrite's words.
  const order = await reply.locator('.session-msg-content').evaluate((el) => [...el.children].map((c) => (c.matches('[data-testid="hidden-sent-back-fold"]') ? 'fold' : c.matches('.markdown-body') ? 'words' : c.matches('[data-testid="hidden-marks"]') ? 'marks' : '')).filter(Boolean));
  expect(order).toEqual(['fold', 'words', 'marks']);
  await fold.getByRole('button', { name: /Reply sent back/ }).click();
  // Opened: the reply whole, one item, its line break kept.
  await expect(fold.getByTestId('hidden-mark')).toHaveText([held]);
  await reply.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-sent-back-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

/** Open a turn's fold: the timeline follows its own bottom, so a click may land while it scrolls. */
async function openTurn(turn: ReturnType<Page['locator']>) {
  const toggle = turn.locator(':scope > .tool-run-toggle');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click({ timeout: 3000 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 1500 });
  }).toPass({ timeout: 30_000 });
}

/** A turn a peer's note started that needed nothing: the note, then a reply that is the marker alone. */
const NOTE = '<walnut-message kind="peer-note" from="Team lead [1a2b3c4d]" from-session="1a2b3c4d-0000-4000-8000-000000000001" from-task="t-lead" title="Landed on main">\nHP_NOTE_BODY nothing for you to do.\n</walnut-message>';
const QUIET_ROWS = [
  ...ROWS.slice(0, 2),
  { role: 'user', text: NOTE, timestamp: at(2), msgId: 'hp-n1' },
  { role: 'assistant', timestamp: at(3), msgId: 'hp-ack', text: ACK },
  { role: 'user', text: 'HP_ASK5 next', timestamp: at(4) },
  { role: 'assistant', timestamp: at(5), msgId: 'hp-5', text: 'HP_FIVE the last answer.' },
];

test('on: a turn that only acknowledged a note stays its one line, and opened it shows the marker as written', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist, errors } = await openChat(page, QUIET_ROWS, { ...WRITTEN, 'hp-ack': ACK });
  await expect(hist).toContainText('HP_FIVE', { timeout: 30_000 });
  // The chat's own row for such a turn, unchanged: what happened, closed, the note off screen.
  const turn = hist.getByTestId('turn-fold').filter({ hasText: 'Received 1 message' });
  await expect(turn).toHaveCount(1);
  await expect(hist).not.toContainText('HP_NOTE_BODY');
  await expect(turn.getByTestId('hidden-mark')).toHaveCount(0);
  await openTurn(turn);
  await expect(turn).toContainText('HP_NOTE_BODY');
  // Where the chat reads "Acknowledged" with the experiment off, the line the session wrote.
  await expect(turn.getByTestId('hidden-mark')).toHaveText([ACK]);
  await expect(turn.getByTestId('no-action-mark')).toHaveCount(0);
  expect(await turn.getByTestId('hidden-mark').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  await turn.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-turn-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('off: a turn that only acknowledged a note opens to "Acknowledged", never the marker', async ({ page }) => {
  await pinExperiment(page, false);
  const { hist } = await openChat(page, QUIET_ROWS);
  const turn = hist.getByTestId('turn-fold').filter({ hasText: 'Received 1 message' });
  await expect(turn).toHaveCount(1, { timeout: 30_000 });
  await openTurn(turn);
  await expect(turn.getByTestId('no-action-mark')).toHaveCount(1);
  await expect(hist.getByTestId('hidden-mark')).toHaveCount(0);
  await expect(hist).not.toContainText('walnut-turn');
});

test('off: the chat reads as before, the fold is the developer switch\'s own, and no raw read is made', async ({ page }) => {
  await pinExperiment(page, false);
  const { hist, errors, rawReads } = await openChat(page);
  const one = hist.locator('.session-msg', { hasText: 'HP_ONE' });
  await expect(one).toContainText('the line is the last line of the reply.');
  await expect(one.getByTestId('hidden-lines-fold')).toHaveCount(1);
  await expect(hist.getByTestId('hidden-mark')).toHaveCount(0);
  await expect(hist.getByTestId('hidden-hints')).toHaveCount(0);
  await expect(one).not.toContainText('walnut-card');
  expect(rawReads).toEqual([]);
  expect(errors).toEqual([]);
});
