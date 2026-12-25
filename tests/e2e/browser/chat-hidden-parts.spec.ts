/**
 * Hidden parts shown in session chats (experiment chat_hidden_parts; 2026-12-05, the user,
 * translated: an experiment he can turn on that shows the hidden things in the right place, in a
 * special colour, so he can test; off for everyone by default).
 *
 * On: the lines Walnut hides from a reply stand where the session wrote them, in the hidden-mark
 * colour, in a saved reply and in one still being written (everything Walnut hid of its own lines as
 * ONE closed line at the end of the reply's text that opens to them: never a bare card line,
 * 2026-12-10, nor a bare tasks line or turn-end marker, nor six closed lines in one reply,
 * 2026-12-15); the reply's words and what a copy takes
 * are unchanged, and the "Hidden by Walnut" fold is not drawn. The transcript's lines no chat
 * draws (a note for the model alone, the engine's bookkeeping) stand beside the row they were
 * written by, the engine's only while its setting keeps them. Off: the chat is as before and no
 * raw read is made.
 *
 * History and the WS are mocked (mock-session-harness.ts). The chat's own read gets rows as the
 * server's parse gives them (words in `text`, the lines taken out in `hidden`); the raw read
 * (`raw=1`) gets each reply whole in `rawText` and a row's `asides`, as src/web/routes/raw-text-json.ts serves them.
 */
import { test, expect, type Page } from '@playwright/test';
import { MOCK_SESSION_ID, injectEvent, mockSession, open, waitForStream, waitForWs } from './mock-session-harness';
import { pinHiddenLines, serveRawReplies } from './hidden-lines-helpers';

const SHOTS = process.env.HIDDEN_PARTS_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? '/tmp'}/shots`;

test.describe.configure({ timeout: 120_000 });

const at = (n: number) => new Date(Date.UTC(2026, 11, 5, 16, 27, n)).toISOString();
/** A reply's one closed line holding one thread line, as `sequence` reads it. */
const ONE_LINE = 'threads:Walnut hid 1 thread line';
/** Its card lines and the tasks line: one closed line, each kind counted under its own name. */
const LINES_AND_TASKS = 'threads:Walnut hid 2 thread lines and 1 task line';
/** Its card lines and the turn-end marker: one closed line. */
const LINES_AND_END = 'threads:Walnut hid 2 thread lines and 1 turn-end line';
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

/** The experiment's switch as this page reads it (`engine`: its "engine's own lines too" setting; unset as shipped; `more`: other experiments for this page; `uiMore`: other `ui` settings for it); its config writes go nowhere. */
async function pinExperiment(page: Page, on: boolean, showHiddenLines = true, engine?: boolean, more: Record<string, boolean> = {}, uiMore: Record<string, unknown> = {}) {
  await pinHiddenLines(page, showHiddenLines);
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    // A config read still in flight when the test ends meets a closed page: nothing is left to answer.
    const res = await route.fetch().catch(() => null);
    if (!res) return;
    const body = await res.json().catch(() => null) as { config: { experimental?: Record<string, boolean>; ui?: Record<string, unknown> } } | null;
    if (!body) return;
    body.config.experimental = { ...(body.config.experimental ?? {}), chat_hidden_parts: on, ...more };
    const ui = { ...(body.config.ui ?? {}), ...uiMore };
    if (engine === undefined) delete ui.hidden_parts_engine; else ui.hidden_parts_engine = engine;
    body.config.ui = ui;
    await route.fulfill({ response: res, json: body }).catch(() => {});
  });
}

/**
 * A browser that was here before, as a person's is at every visit but its first: the page knows its switches before
 * any answer (web/src/hooks/useExperimental.ts keeps them; a test-run window keeps none, so this one is not labelled one).
 */
async function hereBefore(page: Page, flags: Record<string, boolean>) {
  await page.addInitScript((kept) => {
    sessionStorage.setItem('walnut-test-run', '0');
    localStorage.setItem('walnut:experimental-flags', JSON.stringify(kept));
  }, flags);
}

/** `written`: each reply as the raw read gives it, this test's own copy; `hold`: a raw read waits for it; `asides`: the lines no chat draws, by the row they stand beside. */
async function openChat(page: Page, rows: unknown[] = ROWS, written: Record<string, string> = { ...WRITTEN }, hold: { wait?: Promise<void> } = {}, asides: Record<string, unknown[]> = {}, newest?: number) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockSession(page, rows, 'idle');
  const rawReads = await serveRawReplies(page, rows, written, hold, asides, newest);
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
    // A run of thread lines is one closed fold line, that says how many it holds.
    else if (child.matches('[data-testid="hidden-thread-run"]')) out.push(`threads:${child.querySelector('.tool-run-label')?.textContent ?? ''}`);
    else if (child.matches('.markdown-body')) out.push(`words:${(child.textContent ?? '').trim().slice(0, 12)}`);
  }
  return out;
});

test('on: a saved reply shows its hidden lines where they were written, in the hidden-mark colour', async ({ page }) => {
  await pinExperiment(page, true);
  await hereBefore(page, { chat_hidden_parts: true });
  const { hist, errors, rawReads } = await openChat(page);
  const one = hist.locator('.session-msg', { hasText: 'HP_ONE' });
  await expect(one.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  // No tag of Walnut's is drawn bare: all of them, the opening line above the words, the card line and
  // the tasks line under them, are one closed line at the end of the reply's text.
  await expect.poll(() => sequence(one)).toEqual(['words:HP_ONE the l', LINES_AND_TASKS]);
  await expect(one).not.toContainText('<walnut-');
  await expect(one.getByTestId('hidden-mark')).toHaveCount(0);

  // Opened, it says what the lines are, then each line as written in the order written, and its thread
  // ids open their thread: a control, not plain text.
  const cards = one.getByTestId('hidden-thread-fold');
  await expect(cards.locator('.tool-run-label')).toHaveText('Walnut hid 2 thread lines and 1 task line');
  await cards.locator('.tool-run-toggle').click();
  await expect(cards.getByTestId('hidden-mark')).toHaveText([OPEN_A, END_A, ABOUT]);
  await expect(cards.getByTestId('hidden-about')).toContainText('the line that names the tasks the reply is about');
  await expect(one.getByTestId('hidden-card-id').first()).toHaveText('th-5eb5fa81b1fd');

  // One colour for every hidden line, on its own tint, as wide as its words (never the column).
  const mark = cards.getByTestId('hidden-mark').first();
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
  expect(await cards.locator('.tool-run-label').evaluate((el) => getComputedStyle(el).color)).toBe(look.color);

  // The words are the reply's words alone, and the fold of the developer switch is not drawn too.
  await expect(one.locator('.markdown-body')).not.toContainText('walnut-card');
  await expect(hist.getByTestId('hidden-lines-fold')).toHaveCount(0);
  // The chat's own whole read brought the replies as written: one read, and none more for them.
  expect(rawReads).toHaveLength(1);
  expect(new URLSearchParams(rawReads[0]).get('written')).toBe('1');
  await one.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-parts-on.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('on, in a browser that was never here: the whole read goes before the page has its switches, and one read of exactly the chat\'s rows brings the lines', async ({ page }) => {
  await pinExperiment(page, true);
  // The switches come only once the chat's whole read is out.
  let out!: () => void;
  const wholeOut = new Promise<void>((done) => { out = done; });
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname.endsWith(`/sessions/${MOCK_SESSION_ID}/history`) && !['source', 'raw', 'since', 'before'].some((k) => url.searchParams.has(k))) out();
  });
  await page.route('**/api/config', async (route) => { await wholeOut; await route.fallback(); });
  const { hist, errors, rawReads } = await openChat(page);
  const one = hist.locator('.session-msg', { hasText: 'HP_ONE' });
  await expect(one.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => sequence(one)).toEqual(['words:HP_ONE the l', LINES_AND_TASKS]);
  // The reader's own, of exactly the chat's rows: no turn window on top of the tail. It goes a moment
  // after the switches are in, while the reply's closed line already stands (drawn from the row at once).
  await expect.poll(() => rawReads.length).toBe(1);
  const asked = new URLSearchParams(rawReads[0]);
  expect(asked.has('written')).toBe(false);
  expect([asked.get('turns'), asked.get('tail')]).toEqual(['0', String(ROWS.length)]);
  expect(errors).toEqual([]);
});

test('on: a reply for two threads draws its words whole and one closed line after them that opens to its four lines in order', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist } = await openChat(page);
  const two = hist.locator('.session-msg', { hasText: 'HP_TWO_A' });
  // 2026-12-15: one closed line for each run, four in this reply (six in a real one). Now one, after the words, which read as one block.
  await expect(two.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => sequence(two)).toEqual(['words:HP_TWO_A fir', 'threads:Walnut hid 4 thread lines']);
  await expect(two.locator('.markdown-body')).toHaveCount(1);
  await expect(two.locator('.markdown-body')).toContainText('HP_TWO_B second thread.');
  const fold = two.getByTestId('hidden-thread-fold');
  await fold.locator('.tool-run-toggle').click();
  await expect(fold.getByTestId('hidden-mark')).toHaveText([OPEN_A, END_A, OPEN_B, END_B]);
  await two.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/onefold-two-threads-open.png`, clip: (await two.boundingBox())! }).catch(() => {});
  await fold.locator('.tool-run-toggle').click();
  await expect(fold.getByTestId('hidden-mark')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/onefold-two-threads-closed.png`, clip: (await two.boundingBox())! }).catch(() => {});
});

/** A kept status list: the keep rules leave its four lines in the reply (a path the words lack), each read as its words (its id, state and `known` cut off). */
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
  await expect(one.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  await expect(one.getByTestId('hidden-mark')).toHaveCount(0);
  await one.locator('.markdown-body').first().hover();
  await one.locator('.msg-copy-btn', { hasText: 'MD' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.at(-1))).toBe(WORDS_1);
});

test('on: a reply still being written has its closed line from its first hidden line on, and keeps it, same height, when the turn ends', async ({ page }) => {
  await pinExperiment(page, true);
  const rows = [...ROWS];
  const written = { ...WRITTEN };
  const hold: { wait?: Promise<void> } = {};
  const { hist, errors } = await openChat(page, rows, written, hold);
  await waitForStream(page);
  const send = (delta: string) => injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta, msgId: 'hp-live' });
  await send(`${OPEN_B}\nHP_LIVE the answer `);
  const live = hist.locator('.session-msg', { hasText: 'HP_LIVE' });
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  expect(await sequence(live)).toEqual(['words:HP_LIVE the ', ONE_LINE]);
  await live.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/onefold-mid-stream.png`, clip: (await live.boundingBox())! }).catch(() => {});
  await send('goes on.\n');
  await expect(live.locator('.markdown-body')).toContainText('goes on.');
  // The words' own element is the same one after hidden lines arrive below them.
  await live.locator('.markdown-body').first().evaluate((el) => { (el as HTMLElement).dataset.kept = 'yes'; });
  // The turn's last lines, as a stream ends them: no line break after the marker.
  await send(`${END_B}\n${ACK}`);
  await expect.poll(() => sequence(live)).toEqual(['words:HP_LIVE the ', LINES_AND_END]);
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1);
  await expect(live.locator('.markdown-body[data-kept="yes"]')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/hidden-parts-live.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  // The reply's content (its words and its closed line): the row's line of actions under it is no hidden line.
  const heightOf = async (row: ReturnType<Page['locator']>) => ({ content: (await row.locator('.session-msg-content').boundingBox())!.height, row: (await row.boundingBox())!.height });
  const liveHeight = await heightOf(live);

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
  const inPlace = ['words:HP_LIVE the ', LINES_AND_END];
  // 2026-12-15: the last closed line of a reply came about 1.5 s after the turn ended, the row 55 px taller.
  const heights = [liveHeight];
  for (let n = 0; n < 8; n++) {
    expect(await sequence(saved)).toEqual(inPlace);
    heights.push(await heightOf(saved));
    await page.waitForTimeout(200);
  }
  await expect(saved.locator('.markdown-body[data-kept="yes"]')).toHaveCount(1);
  release();
  for (let n = 0; n < 6; n++) {
    await page.waitForTimeout(150);
    heights.push(await heightOf(saved));
  }
  expect(await sequence(saved)).toEqual(inPlace);
  // The row's height at the turn's end, before and after the raw read answers: within 2 px of the live row's.
  const said = heights.map((h) => `${h.content.toFixed(1)}/${h.row.toFixed(1)}`).join(', ');
  console.log(`[onefold] content/row height through the turn's end (live first): ${said}`);
  const content = heights.map((h) => h.content);
  expect(Math.max(...content) - Math.min(...content), said).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('on: a line still being written is never drawn as hidden; a card line is in the closed line from its tag name on, and stays at every frame', async ({ page }) => {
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
  // A card line still being written is in the reply's closed line as soon as it reads as one of Walnut's tags, and
  // stays there at every frame while it is typed and once it closes (2026-12-15 review: `<walnut-card` counted,
  // `<walnut-card o` did not, `open="` did again: the closed line came, went and came). Never drawn as a mark or
  // as words. Every frame from its first character until words sent after it are drawn is sampled.
  await page.evaluate(() => {
    const w = window as unknown as { __hp: { bad: string[]; had: boolean; gone: number; frames: number; stop: boolean } };
    w.__hp = { bad: [], had: false, gone: 0, frames: 0, stop: false };
    const tick = () => {
      if (w.__hp.stop) return;
      w.__hp.frames++;
      const row = [...document.querySelectorAll('.session-msg')].find((r) => r.textContent?.includes('HP_PART'));
      const text = row?.textContent ?? '';
      const marked = row?.querySelectorAll('[data-testid="hidden-mark"]').length ?? 0;
      if (marked || /<walnut-c|walnut-card/.test(text)) w.__hp.bad.push(`${marked} marks: ${text.slice(-80)}`);
      const has = !!row?.querySelector('[data-testid="hidden-thread-run"]');
      if (w.__hp.had && !has) w.__hp.gone++;
      w.__hp.had = w.__hp.had || has;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  /** Ten frames drawn from now: a delta sent before has had its draw. */
  const frames = () => page.evaluate(() => new Promise<void>((done) => {
    const w = window as unknown as { __hp: { frames: number } };
    const until = w.__hp.frames + 10;
    const f = () => (w.__hp.frames >= until ? done() : requestAnimationFrame(f));
    requestAnimationFrame(f);
  }));
  await step('<walnut-ca', 'HP_AFTER');
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1);
  // Typed on one character at a time, through the attribute names that once took it out of the closed line.
  for (const ch of 'rd thread="th-9c41d07ab2e3" state="working"/>') {
    await send(ch);
    await frames();
  }
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1);
  await expect(marks).toHaveCount(0);
  await send('\nHP_LATER the beds are watered.');
  await expect(live.locator('.markdown-body').last()).toContainText('HP_LATER');
  await expect(live.getByTestId('hidden-thread-run')).toHaveCount(1);
  const seen = await page.evaluate(() => { const w = window as unknown as { __hp: { bad: string[]; gone: number; stop: boolean } }; w.__hp.stop = true; return { bad: w.__hp.bad, gone: w.__hp.gone }; });
  expect(seen.bad, 'a frame drew the card line or a mark').toEqual([]);
  expect(seen.gone, 'frames with no closed line after it was drawn').toBe(0);
  expect(await sequence(live.last())).toContain(ONE_LINE);
  await expect(hist).not.toContainText('<walnut-card');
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
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1, { timeout: 30_000 });
  // The words are one block, its code block whole, with the paths the row shows.
  expect(await sequence(reply)).toEqual(['words:HP_PATHS sav', ONE_LINE]);
  await expect(reply.locator('.markdown-body pre')).toHaveCount(1);
  await expect(reply.locator('.markdown-body pre')).toContainText('/mirror/s1/b.txt');
  await expect(reply).not.toContainText('/tmp/notes/');
  await expect(reply.locator('.markdown-body')).toContainText('All good.');
  expect(errors).toEqual([]);
});

test('on: a reply sent back for its language is one line above its rewrite that opens to it, then the note that sent it back', async ({ page }) => {
  await pinExperiment(page, true);
  const held = 'HP_HELD the deploy went out at ten.\nThe check passed.';
  const note = '[Walnut note for you only: the user never sees it] HP_NOTE_ONLY your reply is not in the user\'s language. Write it again.';
  const rows = [
    ...ROWS.slice(0, 2),
    { role: 'user', text: 'HP_ASK6 and the deploy?', timestamp: at(2) },
    // As the server's parse gives the rewrite: the reply sent back in `sentBack`, and first in `hidden`.
    { role: 'assistant', timestamp: at(3), msgId: 'hp-rw', text: 'HP_REWRITE the rewritten answer.', sentBack: held, sentBackFor: 'language', hidden: `${held}\n${END_B}` },
  ];
  const { hist, errors } = await openChat(page, rows, { ...WRITTEN, 'hp-rw': ['HP_REWRITE the rewritten answer.', END_B].join('\n') }, {},
    // As the parse gives them: what the engine wrote before the reply that was sent back, then the note.
    { 'hp-rw': [{ who: 'engine', kind: 'lines', text: 'last-prompt, api-request-blob', count: 2 }, { who: 'walnut', kind: 'note', text: note }] });
  const row = hist.locator('[data-message-id="hp-rw"]');
  const reply = row.locator('.session-msg');
  const fold = row.getByTestId('hidden-sent-back-fold');
  await expect(fold).toHaveAttribute('data-open', 'false', { timeout: 30_000 });
  await expect(fold.locator('.tool-run-label')).toHaveText('Walnut: reply sent back');
  await expect(fold.locator('.process-fold-after')).toHaveText('\u00b7 not in your language');
  expect(await fold.locator('.process-fold-after').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  // Closed, none of its words show; the reply's own hidden line stands after its words, once.
  await expect(hist).not.toContainText('HP_HELD');
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1);
  await expect(reply.getByTestId('hidden-mark')).toHaveCount(0);
  // In the order written: the engine's lines before the reply sent back, that reply, the note that sent it back, then the rewrite (its words, its own hidden line).
  const noteFold = row.getByTestId('hidden-aside-fold');
  await expect(noteFold.locator('.tool-run-label')).toHaveText('Walnut: note for the agent only');
  await expect(noteFold).toHaveAttribute('data-open', 'false');
  await expect(hist).not.toContainText('HP_NOTE_ONLY');
  const order = await row.evaluate((el) => [...el.querySelectorAll('[data-testid="hidden-sent-back-fold"], [data-testid="hidden-aside"], .markdown-body, .session-msg-content > [data-testid="hidden-marks"], .session-msg-content > [data-testid="hidden-thread-run"]')]
    .map((c) => (c.matches('[data-testid="hidden-sent-back-fold"]') ? 'sent-back' : c.matches('[data-testid="hidden-aside"]') ? c.getAttribute('data-kind') : c.matches('.markdown-body') ? 'words' : c.matches('[data-testid="hidden-thread-run"]') ? 'threads' : 'marks')));
  expect(order).toEqual(['lines', 'sent-back', 'note', 'words', 'threads']);
  await fold.getByRole('button', { name: /Walnut: reply sent back/ }).click();
  await expect(fold.getByTestId('hidden-about')).toHaveText('Claude Code wrote this reply. Walnut sent it back because it was not in your language, and shows the rewrite in its place.');
  // Opened: the reply whole, one item, its line break kept.
  await expect(fold.getByTestId('hidden-mark')).toHaveText([held]);
  await noteFold.getByRole('button', { name: /note for the agent only/ }).click();
  await expect(noteFold.getByTestId('hidden-mark')).toHaveText([note]);
  await reply.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-sent-back-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

// 2026-12-16, the user asked "what is this": a Chinese reply the readback check held was labelled "not in your
// language". The fold names why each reply was sent back (history row `sentBackFor`).
test('on: a reply the readback check held says so, never "not in your language"', async ({ page }) => {
  await pinExperiment(page, true);
  const held = 'HP_HELD_RB \u6211\u65b0\u5f00\u4e86\u4e00\u4e2a\u5b50\u4efb\u52a1\u3002';
  const rows = [
    ...ROWS.slice(0, 2),
    { role: 'user', text: 'HP_ASK8 why?', timestamp: at(2) },
    { role: 'assistant', timestamp: at(3), msgId: 'hp-rb', text: 'HP_REWRITE_RB the rewrite.', sentBack: held, sentBackFor: 'readback', hidden: `${held}\n${END_B}` },
  ];
  const { hist, errors } = await openChat(page, rows, { ...WRITTEN, 'hp-rb': ['HP_REWRITE_RB the rewrite.', END_B].join('\n') });
  const fold = hist.locator('[data-message-id="hp-rb"]').getByTestId('hidden-sent-back-fold');
  await expect(fold).toHaveAttribute('data-open', 'false', { timeout: 30_000 });
  await expect(fold.locator('.tool-run-label')).toHaveText('Walnut: reply sent back');
  await expect(fold.locator('.process-fold-after')).toHaveText('\u00b7 unchecked claim');
  await fold.getByRole('button', { name: /Walnut: reply sent back/ }).click();
  await expect(fold.getByTestId('hidden-about')).toHaveText("Claude Code wrote this reply. Walnut's readback check held it: it told a cause, a number or a finished step that nothing in the turn had read at its source, or one more update before that looking was done. What Claude Code wrote next stands in its place.");
  await expect(fold).not.toContainText('not in your language');
  await expect(fold.getByTestId('hidden-mark')).toHaveText([held]);
  await page.screenshot({ path: `${SHOTS}/hidden-sent-back-readback.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('on: a reply sent back holding its card line opens to its words, never the line (review rawline r1 M1)', async ({ page }) => {
  await pinExperiment(page, true);
  const words = 'HP_HELD_CARD the beds are dug.\nThe mulch goes on next week.';
  const held = `${words}\n<walnut-card thread="th-9c41d07ab2e3" state="answered" title="Tomato beds"/>`;
  const rows = [
    ...ROWS.slice(0, 2),
    { role: 'user', text: 'HP_ASK7 and the beds?', timestamp: at(2) },
    { role: 'assistant', timestamp: at(3), msgId: 'hp-rc', text: 'HP_REWRITE_CARD the rewritten answer.', sentBack: held, hidden: `${held}\n${ACK}` },
  ];
  const { hist, errors } = await openChat(page, rows, { ...WRITTEN, 'hp-rc': ['HP_REWRITE_CARD the rewritten answer.', ACK].join('\n') }, {},
    { 'hp-rc': [{ who: 'walnut', kind: 'note', text: '[Walnut note for you only: the user never sees it] HP_NOTE_CARD write it again.' }] });
  const row = hist.locator('[data-message-id="hp-rc"]');
  const fold = row.getByTestId('hidden-sent-back-fold');
  await expect(fold).toHaveAttribute('data-open', 'false', { timeout: 30_000 });
  await fold.getByRole('button', { name: /Walnut: reply sent back/ }).click();
  await expect(fold).toHaveAttribute('data-open', 'true');
  // Opened: the reply's words, one item, its line break kept; its card line nowhere.
  await expect(fold.getByTestId('hidden-mark')).toHaveText([words]);
  await expect(fold).not.toContainText('walnut-card');
  await expect(hist).not.toContainText('walnut-card');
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
  // Where the chat reads "Acknowledged" with the experiment off, one closed line that opens to the line the session wrote.
  const end = turn.getByTestId('hidden-thread-fold');
  await expect(end.locator('.tool-run-label')).toHaveText('Walnut hid 1 turn-end line');
  await expect(turn.getByTestId('hidden-mark')).toHaveCount(0);
  await expect(turn.getByTestId('no-action-mark')).toHaveCount(0);
  await end.locator('.tool-run-toggle').click();
  await expect(turn.getByTestId('hidden-mark')).toHaveText([ACK]);
  expect(await turn.getByTestId('hidden-mark').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  await turn.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/hidden-turn-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

/** The lines no chat draws, as the raw read gives them: before the first reply, before the next message, after the last row. */
const ASIDE_ROWS = [
  { role: 'user', text: 'HP_ASK where is the line?', timestamp: at(0), msgId: 'hp-u1' },
  { role: 'assistant', timestamp: at(1), msgId: 'hp-1', text: 'HP_A_ONE the first answer.' },
  { role: 'user', text: 'HP_A_ASK2 and then?', timestamp: at(2), msgId: 'hp-u2' },
  { role: 'assistant', timestamp: at(3), msgId: 'hp-2', text: 'HP_A_TWO the last answer.' },
];
const HOOKS = '{"subtype":"stop_hook_summary","hookCount":2,"hookInfos":[{"command":"HP_HOOK check-reply"}],"preventedContinuation":false}';
const ASIDES: Record<string, unknown[]> = {
  'hp-1': [{ who: 'engine', kind: 'lines', text: 'attachment:output_style \u00d72, last-prompt, api-request-blob', count: 4 }],
  'hp-u2': [
    { who: 'engine', kind: 'system:stop_hook_summary', text: HOOKS },
    { who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":136000}' },
    { who: 'walnut', kind: 'note', text: '[Walnut note for you only: the user never sees it] HP_NOTE_ONLY check the open items.' },
    { who: 'engine', kind: 'cli-line', text: '<task-notification>\n<task-id>HP_TASK_b1</task-id>\n</task-notification>' },
  ],
  'hp-2': [{ who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":2000}', after: true }],
};
/** What stands beside a row, in order: each line's who, name and words after it. */
/** The hidden colour and its tint, and the duller colour of a hidden line the model does not see and its tint (globals.css, the light theme). */
const HIDDEN = 'rgb(166, 43, 145)';
const HIDDEN_TINT = 'rgba(214, 58, 184, 0.08)';
const UNSEEN = 'rgb(122, 79, 116)';
const UNSEEN_TINT = 'rgba(122, 79, 116, 0.09)';
const asideWords = (asides: ReturnType<Page['locator']>) => asides.getByTestId('hidden-aside').evaluateAll((els) => els.map((el) => {
  const fold = el.querySelector('[data-testid="hidden-aside-fold"]');
  const words = fold ? `${fold.querySelector('.tool-run-label')?.textContent} | ${fold.querySelector('.process-fold-after')?.textContent ?? ''}` : el.textContent;
  return `${el.getAttribute('data-who')} | ${words}`;
}));

test('on: the lines no chat draws stand beside the row they were written by, the engine\'s and Walnut\'s', async ({ page }) => {
  await pinExperiment(page, true);
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, ASIDES);
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  // Before the first reply: the engine's state lines, one plain line that counts and names them.
  const first = hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides');
  await expect(first).toHaveCount(1, { timeout: 30_000 });
  expect(await asideWords(first)).toEqual(['engine | Claude Code: 4 bookkeeping lines \u00b7 model sees 2 \u00b7 seen: attachment:output_style \u00d72 \u00b7 not seen: last-prompt, api-request-blob']);
  expect(await first.getByTestId('hidden-mark').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  // Before his next message: how the turn before it ended, a note for the agent alone, a background task notice.
  const next = hist.locator('[data-message-id="hp-u2"]').getByTestId('hidden-asides');
  expect(await asideWords(next)).toEqual([
    'engine | Claude Code: stop hook summary | \u00b7 2 hooks \u00b7 not seen by the model',
    'engine | Claude Code: turn duration | \u00b7 2m 16s \u00b7 not seen by the model',
    'walnut | Walnut: note for the agent only | \u00b7 seen by the model',
    'engine | Claude Code: background task notice | \u00b7 seen by the model',
  ]);
  // 2026-12-18, the user, translated: "categorize them: which ones the model sees and which it does not". Each line says it, and carries it.
  expect(await next.getByTestId('hidden-aside').evaluateAll((els) => els.map((el) => el.getAttribute('data-reach')))).toEqual(['unseen', 'unseen', 'seen', 'seen']);
  // Closed, no text of theirs is on screen; each opens in place to its own.
  for (const hidden of ['HP_HOOK', 'HP_NOTE_ONLY', 'HP_TASK_b1']) await expect(hist).not.toContainText(hidden);
  const hooks = next.getByTestId('hidden-aside-fold').first();
  await hooks.getByRole('button').click();
  await expect(hooks.getByTestId('hidden-mark')).toHaveText([HOOKS]);
  // The asides stand above the message they were written before, inside its row.
  const [asidesBox, bubbleBox] = await hist.locator('[data-message-id="hp-u2"]').evaluate((row) => {
    const box = (el: Element | null) => { const r = el!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
    return [box(row.querySelector('[data-testid="hidden-asides"]')), box(row.querySelector('.session-msg'))];
  });
  expect(asidesBox.bottom).toBeLessThanOrEqual(bubbleBox.top);
  // After the chat's last row: what the engine wrote when the turn ended.
  const last = hist.locator('[data-message-id="hp-2"]').locator('[data-testid="hidden-asides"][data-after]');
  expect(await asideWords(last)).toEqual(['engine | Claude Code: turn duration | \u00b7 2s \u00b7 not seen by the model']);
  const [replyBox, afterBox] = await hist.locator('[data-message-id="hp-2"]').evaluate((row) => {
    const box = (el: Element | null) => { const r = el!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
    return [box(row.querySelector('.session-msg')), box(row.querySelector('[data-testid="hidden-asides"][data-after]'))];
  });
  expect(afterBox.top).toBeGreaterThanOrEqual(replyBox.bottom);
  await page.screenshot({ path: `${SHOTS}/hidden-asides.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  // Nothing of them is copied with a reply, and nothing breaks.
  expect(errors).toEqual([]);
});

test('on: a count of the engine\'s bookkeeping lines opens in place to each line: its name, what it is, its own fields', async ({ page }) => {
  // 2026-12-07, the user, of the count: "can u acutally show the detail line? ot sur ehwat are tehse", then "not clickable. fix".
  await pinExperiment(page, true);
  const kept = [
    { name: 'attachment:output_style', text: '{"attachment":{"type":"output_style","style":"HP_STYLE"}}', count: 2 },
    { name: 'last-prompt', text: '{"leafUuid":"HP_LEAF"}' },
    { name: 'api-request', text: '{"id":"HP_REQ","params":{"model":"m', more: true },
    { name: 'api-request-blob', text: '', size: 1501 },
  ];
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, {
    'hp-1': [{ who: 'engine', kind: 'lines', text: 'attachment:output_style \u00d72, last-prompt, api-request, api-request-blob', count: 5, lines: kept }],
    // A parse that kept no line's fields (a host not yet updated): the count stays a plain line.
    'hp-2': [{ who: 'engine', kind: 'lines', text: 'last-prompt, atis-latch', count: 2 }],
  });
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  const first = hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides');
  await expect(first).toHaveCount(1, { timeout: 30_000 });
  expect(await asideWords(first)).toEqual(['engine | Claude Code: 5 bookkeeping lines | \u00b7 model sees 2 \u00b7 seen: attachment:output_style \u00d72 \u00b7 not seen: last-prompt, api-request, api-request-blob']);
  // Closed: nothing a line holds is on screen.
  for (const hidden of ['HP_STYLE', 'HP_LEAF', 'HP_REQ']) await expect(hist).not.toContainText(hidden);
  const fold = first.getByTestId('hidden-aside-fold');
  const button = fold.getByRole('button');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  // 2026-12-09, the user, of this fold when it read "Engine": "is this the walnut one or the claude code one, can we
  // make it clear there, also what is this?" Opened, it says first whose lines these are, then each line what it is.
  await expect(fold.getByTestId('hidden-about')).toHaveText("Lines from Claude Code's own session file at this place: its bookkeeping, written by Claude Code, not by Walnut. What each kind is stands under its name. Some carry text that came from elsewhere (a queued message, a hook's output). They are grouped by whether the model sees the line itself.");
  await expect(fold.getByTestId('hidden-mark')).toHaveCount(4);
  // Each group under its heading: the lines the model sees first.
  await expect(fold.getByTestId('hidden-group')).toHaveText(['Seen by the model (2)', 'Not seen by the model (3)']);
  await expect(fold.locator('.chat-hidden-mark-name')).toHaveText(['attachment:output_style \u00d72', 'last-prompt', 'api-request', 'api-request-blob']);
  await expect(fold.locator('.chat-hidden-mark-words')).toHaveText([
    'Something Claude Code attached for the model here: the reply style in effect, repeated to the model each turn.',
    "Claude Code's bookmark of where the conversation ends now: the id of its newest line, sometimes with the last prompt's first words.",
    'One request Claude Code sent to the model: its settings (model, limits), not the messages.',
    "Claude Code's copy of one message exactly as it went to the model. The model got the message, not this copy.",
  ]);
  // Under its head each line holds its own fields as written.
  const marks = fold.getByTestId('hidden-mark');
  await expect(marks.nth(0)).toContainText('{"attachment":{"type":"output_style","style":"HP_STYLE"}}');
  await expect(marks.nth(1)).toContainText('{"leafUuid":"HP_LEAF"}');
  await expect(marks.nth(2)).toContainText('{"id":"HP_REQ","params":{"model":"m\n[cut: the first 35 characters]', { useInnerText: true });
  await expect(marks.nth(3)).toContainText('[not kept: 1,501 characters]');
  // The sentence is in the reading font, the name and the fields in the code font: it does not read as more data.
  const fonts = await marks.nth(0).evaluate((el) => {
    const font = (sel: string) => getComputedStyle(el.querySelector(sel)!).fontFamily;
    return { name: font('.chat-hidden-mark-name'), words: font('.chat-hidden-mark-words') };
  });
  expect(fonts.name).toContain('monospace');
  expect(fonts.words).not.toContain('monospace');
  expect(await fold.getByTestId('hidden-mark').first().evaluate((el) => getComputedStyle(el).color)).toBe('rgb(166, 43, 145)');
  // The reply under it stays where it is read: below the opened lines.
  const [foldBox, replyBox] = await hist.locator('[data-message-id="hp-1"]').evaluate((row) => {
    const box = (el: Element | null) => { const r = el!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
    return [box(row.querySelector('[data-testid="hidden-asides"]')), box(row.querySelector('.session-msg'))];
  });
  expect(foldBox.bottom).toBeLessThanOrEqual(replyBox.top);
  await page.screenshot({ path: `${SHOTS}/hidden-state-lines-open.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  // By the keyboard too, and it closes again.
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(hist).not.toContainText('HP_LEAF');
  // The older parse's count: a plain line, nothing to open.
  const plain = hist.locator('[data-message-id="hp-2"]').getByTestId('hidden-asides');
  expect(await asideWords(plain)).toEqual(['engine | Claude Code: 2 bookkeeping lines \u00b7 model sees none \u00b7 not seen: last-prompt, atis-latch']);
  await expect(plain.getByRole('button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('on: the fold of the user\'s screenshot says it is Claude Code\'s, and each of its lines what it is', async ({ page }) => {
  // 2026-12-09: "Engine: 59 state lines · queue-operation:remove ×55, last-prompt, mode, atis-latch, queue-operation:dequeue",
  // opened to raw fields. The user: "is this the walnut one or the claude code one ... also what is this?"
  await pinExperiment(page, true);
  const notice = (n: number) => ({ name: 'queue-operation:remove', text: `{"operation":"remove","content":"<task-notification>\\n<task-id>HP_BG${n}</task-id>\\n<summary>Monitor event`, more: true });
  const kept = [notice(1), notice(2), { name: 'last-prompt', text: '{"leafUuid":"HP_LEAF"}' }, { name: 'mode', text: '{"mode":"normal"}' }, { name: 'atis-latch', text: '{"atis":""}' }, { name: 'queue-operation:dequeue', text: '{"operation":"dequeue"}' }];
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, {
    'hp-1': [{ who: 'engine', kind: 'lines', text: 'queue-operation:remove ×55, last-prompt, mode, atis-latch, queue-operation:dequeue', count: 59, lines: kept }],
  });
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  const first = hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides');
  await expect(first).toHaveCount(1, { timeout: 30_000 });
  // The line names its writer before it is opened.
  expect(await asideWords(first)).toEqual(['engine | Claude Code: 59 bookkeeping lines | · model sees none · not seen: queue-operation:remove ×55, last-prompt, mode, atis-latch, queue-operation:dequeue']);
  await expect(hist).not.toContainText('Engine:');
  const fold = first.getByTestId('hidden-aside-fold');
  await fold.getByRole('button').click();
  await expect(fold.getByTestId('hidden-about')).toContainText('written by Claude Code, not by Walnut');
  await expect(fold.locator('.chat-hidden-mark-name')).toHaveText(['queue-operation:remove', 'queue-operation:remove', 'last-prompt', 'mode', 'atis-latch', 'queue-operation:dequeue']);
  await expect(fold.locator('.chat-hidden-mark-words')).toHaveText([
    // Said once for the kind, on its first line: the second remove has its name and its fields.
    'Claude Code took a waiting message out of its queue: handed to the model in the middle of a turn, or dropped. The message is in "content" when it has text. This line is only the record of it.',
    "Claude Code's bookmark of where the conversation ends now: the id of its newest line, sometimes with the last prompt's first words.",
    'Which mode Claude Code is working in, noted again each turn (for example normal).',
    'An internal marker Claude Code writes for itself after a turn. It is not documented, and it was empty in every transcript read so far.',
    'Claude Code took the next waiting message from its queue to start a turn with it.',
  ]);
  await expect(fold.getByTestId('hidden-mark').nth(1)).toHaveText(/^queue-operation:remove\{"operation":"remove".*HP_BG2/s);
  // The sentence stands under the name, never beside it: one layout for a short sentence and a long one.
  const stacked = await fold.getByTestId('hidden-mark-head').evaluateAll((heads) => heads.filter((h) => h.children.length === 2).map((h) => h.children[1]!.getBoundingClientRect().top >= h.children[0]!.getBoundingClientRect().bottom - 1));
  expect(stacked).toEqual([true, true, true, true, true]);
  // The lines the parse only counted are said last, as before.
  await expect(fold.getByTestId('hidden-mark').last()).toHaveText('53 more lines, in the groups named above');
  // The heading counts its whole group, and says how many of them are shown.
  await expect(fold.getByTestId('hidden-group')).toHaveText(['Not seen by the model (59, 6 shown)']);
  await page.screenshot({ path: `${SHOTS}/hidden-lines-whose.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('on: a fold of bookkeeping lines tells the ones the model sees from the ones it does not', async ({ page }) => {
  // 2026-12-18, the user, on "Claude Code: 3 bookkeeping lines · attachment:output_style, api-request-blob, api-request",
  // translated: "categorize them: which ones the model sees and which it does not". The reply style goes to the model each
  // turn; the request and its copy are Claude Code's own records. A hook's output goes or not by the moment its hook ran.
  await pinExperiment(page, true);
  const hook = (event: string, out: string) => ({ name: 'attachment:hook_success', text: `{"attachment":{"type":"hook_success","hookName":"${event}","hookEvent":"${event}","content":"${out}"}}` });
  const kept = [
    { name: 'api-request-blob', text: '', size: 2143 },
    { name: 'attachment:output_style', text: '{"attachment":{"type":"output_style","style":"HP_STYLE"}}' },
    { name: 'api-request', text: '{"id":"HP_REQ","params":{"model":"m', more: true },
    hook('SessionStart', 'HP_HOOK_SEEN'),
    hook('PostToolUse', 'HP_HOOK_UNSEEN'),
    { name: 'type-of-a-later-version', text: '{"x":"HP_LATER"}' },
  ];
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, {
    'hp-1': [{ who: 'engine', kind: 'lines', text: 'api-request-blob, attachment:output_style, api-request, attachment:hook_success \u00d72, type-of-a-later-version', count: 6, lines: kept }],
  });
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  const first = hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides');
  await expect(first).toHaveCount(1, { timeout: 30_000 });
  // Closed, the line already says how many the model sees (what a narrow chat keeps when it cuts the line), then names them in groups.
  expect(await asideWords(first)).toEqual(['engine | Claude Code: 6 bookkeeping lines | \u00b7 model sees 2, 1 not known \u00b7 seen: attachment:output_style, attachment:hook_success \u00b7 not seen: api-request-blob, api-request, attachment:hook_success \u00b7 not known: type-of-a-later-version']);
  const fold = first.getByTestId('hidden-aside-fold');
  // 2026-12-21, the user: "can we make the mode see and not see different color". A mixed count keeps the hidden colour
  // on its name; the names of the lines the model does not see are duller, the others the hidden colour.
  const colorOf = (el: Element) => getComputedStyle(el).color;
  expect(await fold.locator('.tool-run-label').evaluate(colorOf)).toBe(HIDDEN);
  expect(await fold.locator('.process-fold-after-part').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-reach') ?? 'count'} ${getComputedStyle(el).color}`)))
    .toEqual([`count ${HIDDEN}`, `seen ${HIDDEN}`, `unseen ${UNSEEN}`, `unknown ${HIDDEN}`]);
  await fold.getByRole('button').click();
  // Opened: each group under its heading, in the order written inside a group.
  const drawn = await fold.locator('[data-testid="hidden-group"], .chat-hidden-mark-name').evaluateAll((els) => els.map((el) => (el.matches('[data-testid="hidden-group"]') ? `# ${el.textContent} [${el.getAttribute('data-reach')}]` : el.textContent)));
  expect(drawn).toEqual([
    '# Seen by the model (2) [seen]', 'attachment:output_style', 'attachment:hook_success',
    '# Not seen by the model (3) [unseen]', 'api-request-blob', 'api-request', 'attachment:hook_success',
    '# Not known whether the model sees these (1) [unknown]', 'type-of-a-later-version',
  ]);
  const marks = fold.getByTestId('hidden-mark');
  await expect(marks.nth(1)).toContainText('HP_HOOK_SEEN');
  await expect(marks.nth(4)).toContainText('HP_HOOK_UNSEEN');
  // The sentence under a name agrees with its group: a hook's output the model does not get is not "attached for the model".
  await expect(marks.nth(1).locator('.chat-hidden-mark-words')).toHaveText('Something Claude Code attached for the model here: a hook that ran and passed, with its output.');
  await expect(marks.nth(4).locator('.chat-hidden-mark-words')).toHaveText('Something Claude Code noted here for itself, not for the model: a hook that ran and passed, with its output.');
  // A heading is plain words in the hidden colour above its lines, in the reading font, with no box of its own.
  const head = await fold.getByTestId('hidden-group').first().evaluate((el) => {
    const cs = getComputedStyle(el);
    const next = el.nextElementSibling!.getBoundingClientRect();
    return { color: cs.color, font: cs.fontFamily, background: cs.backgroundColor, above: el.getBoundingClientRect().bottom <= next.top };
  });
  expect(head.color).toBe(HIDDEN);
  expect(head.font).not.toContain('monospace');
  expect(head.background).toBe('rgba(0, 0, 0, 0)');
  expect(head.above).toBe(true);
  // The group the model does not see is duller: its heading, and each of its lines with its tint; the others keep the hidden colour.
  expect(await fold.getByTestId('hidden-group').evaluateAll((els) => els.map((el) => getComputedStyle(el).color))).toEqual([HIDDEN, UNSEEN, HIDDEN]);
  const tones = await marks.evaluateAll((els) => els.map((el) => { const cs = getComputedStyle(el); return `${el.getAttribute('data-reach')} ${cs.color} ${cs.backgroundColor}`; }));
  expect(tones).toEqual([
    `seen ${HIDDEN} ${HIDDEN_TINT}`, `seen ${HIDDEN} ${HIDDEN_TINT}`,
    `unseen ${UNSEEN} ${UNSEEN_TINT}`, `unseen ${UNSEEN} ${UNSEEN_TINT}`, `unseen ${UNSEEN} ${UNSEEN_TINT}`,
    `unknown ${HIDDEN} ${HIDDEN_TINT}`,
  ]);
  // Nothing in the fold is wider than the chat.
  expect(await hist.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/hidden-lines-reach.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

/** Hidden lines of every answer to "does the model see it": a mixed count, a count of none, a line of the engine's it does not see, a note it does. */
const REACH_ASIDES: Record<string, unknown[]> = {
  'hp-1': [
    {
      who: 'engine', kind: 'lines', text: 'attachment:output_style, api-request-blob, api-request', count: 3,
      lines: [{ name: 'attachment:output_style', text: '{"attachment":{"type":"output_style","style":"HP_STYLE"}}' }, { name: 'api-request-blob', text: '', size: 2766 }, { name: 'api-request', text: '{"id":"HP_REQ"}' }],
    },
    { who: 'walnut', kind: 'note', text: 'HP_NOTE write it again.' },
    { who: 'engine', kind: 'system:stop_hook_summary', text: HOOKS },
  ],
  'hp-2': [
    { who: 'engine', kind: 'lines', text: 'api-request-blob, api-request', count: 2, lines: [{ name: 'api-request-blob', text: '', size: 2766 }, { name: 'api-request', text: '{"id":"HP_REQ_2"}' }] },
    { who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":19000}', after: true },
  ],
};
/** For a picture: the pointer off the chat and a fold's opening over, so no row is drawn hovered or half open. */
const settled = async (page: Page) => { await page.mouse.move(0, 0); await page.waitForTimeout(350); };
/** Every hidden aside drawn in the chat: its words (asideWords), then the colour of its name. */
const asideTones = (hist: ReturnType<Page['locator']>) => hist.getByTestId('hidden-aside').evaluateAll((els) => els.map((el) => {
  const fold = el.querySelector('[data-testid="hidden-aside-fold"]');
  const name = fold ? fold.querySelector('.tool-run-label')! : el.querySelector('.chat-hidden-mark')!;
  const words = fold ? `${name.textContent} | ${fold.querySelector('.process-fold-after')?.textContent ?? ''}` : el.textContent;
  return `${words} | ${getComputedStyle(name).color}`;
}));

test('on: a hidden line the model does not see is duller, one it sees keeps the hidden colour', async ({ page }) => {
  // 2026-12-21, the user, on a chat whose hidden lines were all one colour: "can we make the mode see and not see different color".
  await pinExperiment(page, true);
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, REACH_ASIDES);
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  await expect(hist.getByTestId('hidden-aside')).toHaveCount(5, { timeout: 30_000 });
  expect(await asideTones(hist)).toEqual([
    // Mixed: the hidden colour on its name (its groups carry theirs, the case above).
    `Claude Code: 3 bookkeeping lines | \u00b7 model sees 1 \u00b7 seen: attachment:output_style \u00b7 not seen: api-request-blob, api-request | ${HIDDEN}`,
    `Walnut: note for the agent only | \u00b7 seen by the model | ${HIDDEN}`,
    `Claude Code: stop hook summary | \u00b7 2 hooks \u00b7 not seen by the model | ${UNSEEN}`,
    // None of its lines reaches the model: the whole line is duller, closed and opened.
    `Claude Code: 2 bookkeeping lines | \u00b7 model sees none \u00b7 not seen: api-request-blob, api-request | ${UNSEEN}`,
    `Claude Code: turn duration | \u00b7 19s \u00b7 not seen by the model | ${UNSEEN}`,
  ]);
  const none = hist.locator('[data-message-id="hp-2"]').getByTestId('hidden-aside-fold').first();
  await none.getByRole('button').click();
  const opened = await none.locator('.process-fold-chevron, .process-fold-after, [data-testid="hidden-about"], [data-testid="hidden-group"], [data-testid="hidden-mark"]').evaluateAll((els) => els.map((el) => getComputedStyle(el).color));
  expect(opened.length).toBeGreaterThanOrEqual(6);
  expect([...new Set(opened)]).toEqual([UNSEEN]);
  expect(await none.getByTestId('hidden-mark').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(UNSEEN_TINT);
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/hidden-lines-two-colours.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

test('on, with "Lines the model does not see too" off: only the lines the model sees, or may see, are drawn', async ({ page }) => {
  // 2026-12-21, the user: "also has a sub option to turn the modelnot see one hideen".
  await pinExperiment(page, true, true, undefined, {}, { hidden_parts_unseen: false });
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, REACH_ASIDES);
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  await expect(hist.getByTestId('hidden-aside')).toHaveCount(2, { timeout: 30_000 });
  // The count counts the one line left; the count of none, the hook summary and the turn's duration are not drawn.
  expect(await asideTones(hist)).toEqual([
    `Claude Code: 1 bookkeeping line | \u00b7 model sees 1 \u00b7 seen: attachment:output_style | ${HIDDEN}`,
    `Walnut: note for the agent only | \u00b7 seen by the model | ${HIDDEN}`,
  ]);
  await expect(hist.locator('[data-message-id="hp-2"]').getByTestId('hidden-asides')).toHaveCount(0);
  // Opened, it holds that line alone, under its one heading.
  const fold = hist.getByTestId('hidden-aside-fold').first();
  await fold.getByRole('button').click();
  expect(await fold.locator('[data-testid="hidden-group"], .chat-hidden-mark-name').evaluateAll((els) => els.map((el) => el.textContent))).toEqual(['Seen by the model (1)', 'attachment:output_style']);
  await expect(hist).not.toContainText('HP_REQ');
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/hidden-lines-unseen-off.png`, clip: (await hist.boundingBox())! }).catch(() => {});
  expect(errors).toEqual([]);
});

/** A chat longer than its box: filler turns, then a reply with a count before it, a short turn, and a last reply with a count after it. */
const LONG_ROWS = [
  ...Array.from({ length: 12 }, (_, i) => (i % 2 === 0
    ? { role: 'user', text: i === 0 ? 'HP_ASK where is the line?' : `HP_FILL_ASK ${i}`, timestamp: at(i), msgId: `hp-f${i}` }
    : { role: 'assistant', timestamp: at(i), msgId: `hp-f${i}`, text: Array.from({ length: 6 }, (_l, n) => `HP_FILL ${i}.${n} a line of an older answer.`).join('\n\n') })),
  { role: 'assistant', timestamp: at(20), msgId: 'hp-mid', text: 'HP_MID the answer before the last.' },
  { role: 'user', text: 'HP_LAST_ASK and then?', timestamp: at(21), msgId: 'hp-u-last' },
  { role: 'assistant', timestamp: at(22), msgId: 'hp-last', text: 'HP_LAST the last answer.' },
];
/** `n` bookkeeping lines as the parse keeps them, each cut at its first 300 characters. */
const longLines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ name: `attachment:hp_${tag}_${i}`, text: `{"${tag}":"${`HP_${tag.toUpperCase()}_${i} `.repeat(40)}`.slice(0, 300), more: true }));
const countOf = (n: number, tag: string, after = false) => ({ who: 'engine', kind: 'lines', text: `${n} lines of ${tag}`, count: n, lines: longLines(n, tag), ...(after ? { after: true } : {}) });
/**
 * Where an opened row, the chat's box and what lies over the box stand. The room is measured from
 * the page itself (what is on top at each point down the box; the composer's top edge), never from
 * the numbers the product scrolls by.
 */
const standing = async (hist: ReturnType<Page['locator']>, fold: ReturnType<Page['locator']>) => fold.evaluate((row, box) => {
  const scroller = (box as HTMLElement).closest('.session-history') ?? (box as HTMLElement);
  const panel = scroller.closest('.session-panel')!;
  const s = scroller.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  const composer = panel.querySelector('.session-panel-input')!.getBoundingClientRect();
  // The first point down the box, in the rows' column, where the chat itself is on top: whatever
  // floats over its top (the header, a strip or a notice under it) ends above it.
  const x = Math.min(s.right - 40, s.left + 60);
  let clear = s.top;
  while (clear < s.bottom && !scroller.contains(document.elementFromPoint(x, clear + 1))) clear += 2;
  return {
    top: r.top, bottom: r.bottom, height: r.height, lineTop: (row.querySelector('button') ?? row).getBoundingClientRect().top,
    roomTop: clear, roomBottom: Math.min(composer.top, s.bottom), boxTop: s.top,
    scrollTop: scroller.scrollTop, gap: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    glass: scroller.matches('.session-panel.is-glass-chat .session-panel-body .session-history'),
  };
}, (await hist.elementHandle())!);

for (const glass of [false, true]) {
  test(`on: a count opened at the chat's end stands whole above the box you type in; one opened further up moves nothing${glass ? ' (glass edges)' : ''}`, async ({ page }) => {
    // 2026-12-07: the chat's last line opened under the composer, and showed only after scrolling down.
    await pinExperiment(page, true, true, undefined, { chat_glass_edges: glass });
    const { hist, errors } = await openChat(page, LONG_ROWS, {}, {}, { 'hp-mid': [countOf(6, 'mid')], 'hp-last': [countOf(4, 'end', true)] });
    await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
    const last = hist.locator('[data-message-id="hp-last"]').locator('[data-testid="hidden-asides"][data-after]').getByTestId('hidden-aside-fold');
    const mid = hist.locator('[data-message-id="hp-mid"]').getByTestId('hidden-aside-fold');
    await expect(last).toHaveCount(1, { timeout: 30_000 });
    // At rest the chat is at its end, and the closed line is in view.
    await expect.poll(async () => (await standing(hist, last)).gap, { timeout: 15_000 }).toBeLessThanOrEqual(2);
    const closed = await standing(hist, last);
    expect(closed.glass).toBe(glass);
    expect(closed.bottom).toBeLessThanOrEqual(closed.roomBottom);
    // Opened where it stands: all of it is in the room, above the composer, its own line still in view.
    await last.getByRole('button').click();
    await expect(last.getByTestId('hidden-mark')).toHaveCount(4);
    await expect.poll(async () => { const g = await standing(hist, last); return g.bottom - g.roomBottom; }, { timeout: 5_000 }).toBeLessThanOrEqual(0);
    const opened = await standing(hist, last);
    expect(opened.height).toBeGreaterThan(closed.height + 100);
    expect(opened.height).toBeLessThan(opened.roomBottom - opened.roomTop);
    expect(opened.lineTop).toBeGreaterThanOrEqual(opened.roomTop);
    expect(opened.scrollTop).toBeGreaterThan(closed.scrollTop + 100);
    await page.screenshot({ path: `${SHOTS}/hidden-last-line-open${glass ? '-glass' : ''}.png` }).catch(() => {});
    // By the keyboard the same: closed, then opened with Enter, it stands in the room again.
    await last.getByRole('button').focus();
    await page.keyboard.press('Enter');
    await expect(last.getByTestId('hidden-mark')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(last.getByTestId('hidden-mark')).toHaveCount(4);
    await expect.poll(async () => { const g = await standing(hist, last); return g.bottom - g.roomBottom; }, { timeout: 5_000 }).toBeLessThanOrEqual(0);
    await page.keyboard.press('Enter');
    await expect(last.getByTestId('hidden-mark')).toHaveCount(0);
    // Reading further up (the wheel left the end): a line opened there grows downward and the page stays put.
    const box = (await hist.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await standing(hist, mid)).gap, { timeout: 5_000 }).toBeGreaterThan(100);
    // The wheel's own scroll has ended: WebKit eases it over some frames, and a place read on the
    // way (1345, 1339, 1338 in three runs) is not where the box rests (1336 in each).
    await expect.poll(async () => {
      const was = (await standing(hist, mid)).scrollTop;
      await page.waitForTimeout(200);
      return (await standing(hist, mid)).scrollTop - was;
    }, { timeout: 5_000 }).toBe(0);
    const before = await standing(hist, mid);
    await mid.getByRole('button').click();
    await expect(mid.getByTestId('hidden-mark')).toHaveCount(6);
    await page.waitForTimeout(700);
    const after = await standing(hist, mid);
    expect(after.bottom).toBeGreaterThan(after.roomBottom);
    expect(after.scrollTop).toBe(before.scrollTop);
    expect(after.lineTop).toBe(before.lineTop);
    expect(errors).toEqual([]);
  });
}

/**
 * Where a reader further up stands: the line in the middle of the chat (the first paragraph that
 * reaches under the middle, or with `words` given the paragraph that holds them, the `nth` of those
 * that do: a reply drawn again as written is a new element with the same words), its row, the top of
 * every row's words, how many hidden lines stand in view above it, and the box's scroll.
 */
const readingAt = (hist: ReturnType<Page['locator']>, words?: string, nth = 0) => hist.evaluate((box, [want, which]) => {
  const edge = box.getBoundingClientRect();
  const middle = edge.top + edge.height / 2;
  const at = (el: Element) => Math.round((el.getBoundingClientRect().top - edge.top) * 10) / 10;
  const lines = [...box.querySelectorAll('.session-msg p')];
  const line = want ? lines.filter((p) => p.textContent === want)[which] : lines.find((p) => p.getBoundingClientRect().bottom > middle);
  if (!line) return null;
  const tops: Record<string, number> = {};
  for (const row of box.querySelectorAll('[data-message-id]')) {
    const said = row.querySelector('.session-msg');
    if (said) tops[row.getAttribute('data-message-id')!] = at(said);
  }
  const top = line.getBoundingClientRect().top;
  const landedAbove = [...box.querySelectorAll('[data-testid="hidden-asides"], [data-testid="hidden-mark"], [data-testid="hidden-thread-run"]')]
    .filter((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= edge.top && r.bottom <= top + 1; }).length;
  const blocks = [...box.querySelectorAll('[data-testid="hidden-asides"]')].map((el) => Math.round(el.getBoundingClientRect().height));
  return {
    blocks: `${blocks.length} hidden blocks ${blocks.reduce((a, b) => a + b, 0)} px`,
    text: line.textContent ?? '', line: at(line), fromMiddle: Math.round(top + line.getBoundingClientRect().height / 2 - middle),
    row: line.closest('[data-message-id]')?.getAttribute('data-message-id') ?? '', tops, landedAbove,
    scrollTop: box.scrollTop, scrollHeight: box.scrollHeight,
  };
}, [words, nth] as const);

/**
 * The reader wheels until the paragraph with these words is the line in the middle of the chat, with the chat
 * still: each wheel is given time to land before the next look (WebKit applies a wheel some frames later, and
 * a look taken before it lands wheels twice).
 */
async function wheelToMiddle(page: Page, hist: ReturnType<Page['locator']>, words: string, nth = 0) {
  const box = (await hist.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const scrolled = () => hist.evaluate((el) => el.scrollTop);
  let last = -1;
  let stillFor = 0;
  await expect.poll(async () => {
    const now = await scrolled();
    stillFor = now === last ? stillFor + 1 : 0;
    last = now;
    if (stillFor < 3) return 'moving';
    const want = await readingAt(hist, words, nth);
    const off = want?.fromMiddle;
    if (off !== undefined && Math.abs(off) <= 6 && (await readingAt(hist))?.line === want!.line) return 'there';
    stillFor = 0;
    await page.mouse.wheel(0, off === undefined ? -300 : off);
    return 'wheeled';
  }, { timeout: 90_000, intervals: [150] }).toBe('there');
}

/**
 * The line read, sampled for a while after something landed: how far it ever stood from where it was, and what
 * was seen each time it moved (its top, the box's scroll and height), for the failure to say what happened.
 */
async function worstDrift(page: Page, hist: ReturnType<Page['locator']>, words: string, was: number, nth = 0) {
  let worst = 0;
  const seen: string[] = [`was ${was}`];
  for (let i = 0; i < 30; i++) {
    const now = (await readingAt(hist, words, nth))!;
    worst = Math.max(worst, Math.abs(now.line - was));
    const row = `${i}: line ${now.line} scrollTop ${now.scrollTop} height ${now.scrollHeight} (${now.blocks})`;
    if (seen.at(-1)!.slice(seen.at(-1)!.indexOf(':')) !== row.slice(row.indexOf(':'))) seen.push(row);
    await page.waitForTimeout(50);
  }
  return { worst, seen: seen.join('; ') };
}

/** A transcript longer than the chat first draws: its older turns come with "Load earlier turns". */
const EARLIER_ROWS = Array.from({ length: 150 }, (_, i) => (i % 2 === 0
  ? { role: 'user', text: i === 0 ? 'HP_ASK the first question' : i === 148 ? 'HP_ASK the last question' : `HP_EARLY_ASK ${i}`, timestamp: at(i), msgId: `hp-e${i}` }
  : { role: 'assistant', timestamp: at(i), msgId: `hp-e${i}`, text: Array.from({ length: 3 }, (_l, n) => `HP_EARLY ${i}.${n} a line of an older answer.`).join('\n\n') }));

// 2026-12-12: in his chat, 0.5 to 3.1 s after "Load earlier turns" two rows above the one he read each got their
// hidden lines (33 and 35 px): scrollTop stayed, scrollHeight grew by 68, and his line went down 68 px.
// The class: anything the raw read brings after its rows are drawn (it answers late on a long transcript). The
// line held is the one in the middle of the chat: what lands above it, in view or not, leaves it still.
for (const [what, bound, words, next] of [
  ['a paragraph of an answer', false, 'HP_FILL 7.3 a line of an older answer.', 'hp-f8'],
  ['a paragraph of an answer (window bound)', true, 'HP_FILL 7.3 a line of an older answer.', 'hp-f8'],
  // A row one line tall: its hidden lines land inside it, above its words, so its own top says nothing.
  ['a short message', false, 'HP_FILL_ASK 8', 'hp-f9'],
] as const) {
  test(`on: hidden lines that land late never move the line in the middle of a reader's view: ${what}`, async ({ page }) => {
    await pinExperiment(page, true, true, undefined, { chat_render_window_bound: bound });
    let land!: () => void;
    const hold = { wait: new Promise<void>((done) => { land = done; }) };
    // Lines before every older row (above the view, in view above the line read, inside its own row, below it)
    // and after the last row.
    const asides = { ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`hp-f${i + 1}`, [countOf(2, `r${i + 1}`)]])), 'hp-last': [countOf(2, 'z', true)] };
    const { hist, errors, rawReads } = await openChat(page, LONG_ROWS, {}, hold, asides);
    await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
    await wheelToMiddle(page, hist, words);
    const before = (await readingAt(hist))!;
    expect(before.text).toBe(words);
    expect(await hist.getByTestId('hidden-asides').count()).toBe(0);
    // The read answers now.
    land();
    await expect.poll(() => hist.getByTestId('hidden-asides').count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(12);
    const { worst, seen } = await worstDrift(page, hist, words, before.line);
    const after = (await readingAt(hist, words))!;
    // The lines are really there: the box is taller by all of them and scrolled by those above the line read,
    // some of which landed in view (the ones of its own row at least).
    expect(after.scrollHeight).toBeGreaterThan(before.scrollHeight + 250);
    expect(after.scrollTop).toBeGreaterThan(before.scrollTop + 100);
    expect(after.landedAbove).toBeGreaterThanOrEqual(1);
    expect(worst, `${seen}; raw reads ${rawReads.join(' ')}`).toBeLessThanOrEqual(1);
    // The row under it is pushed by its own lines, which landed under the line read: as a row opened there would.
    expect(after.tops[next]! - before.tops[next]!).toBeGreaterThan(20);
    expect(errors).toEqual([]);
  });
}

test('on: a reply drawn again as written, its hidden lines in its one closed line at its end, leaves the paragraph read still', async ({ page }) => {
  // The words of a reply are drawn again when it arrives as written: the paragraph read is a new element then,
  // found again by its words. Another paragraph of the reply says the same words (a table says "yes" in many
  // cells): the one read is the second of them.
  await pinExperiment(page, true);
  let land!: () => void;
  const hold = { wait: new Promise<void>((done) => { land = done; }) };
  const TWICE = 'HP_SAME the same words twice.';
  const said = ['HP_W 0 first.', TWICE, 'HP_W 2 third.', 'HP_W 3 fourth.', TWICE, 'HP_W 5 sixth.'];
  const rows = LONG_ROWS.map((r) => (r.msgId === 'hp-f7' ? { ...r, text: said.join('\n\n'), hidden: [OPEN_A, END_A, OPEN_B, END_B].join('\n') } : r));
  const written = { 'hp-f7': [OPEN_A, said[0], END_A, '', OPEN_B, said.slice(1).join('\n\n'), END_B].join('\n') };
  const { hist, errors } = await openChat(page, rows, written, hold);
  await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
  await wheelToMiddle(page, hist, TWICE, 1);
  const before = (await readingAt(hist))!;
  expect(before.text).toBe(TWICE);
  expect(before.line).toBe((await readingAt(hist, TWICE, 1))!.line);
  const reply = hist.locator('[data-message-id="hp-f7"]');
  // Its lines are Walnut's own: one closed line at the reply's end before the read answers, and after it.
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1);
  land();
  await page.waitForTimeout(1500);
  await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1);
  await expect(reply.locator('.markdown-body')).toHaveCount(1);
  const { worst, seen } = await worstDrift(page, hist, TWICE, before.line, 1);
  const after = (await readingAt(hist, TWICE, 1))!;
  expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(1);
  expect(worst, seen).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

// 2026-12-15 review: the server's about read takes a reply's about line off its text, so it is in no hidden text;
// a reply whose only hidden line it is drew its closed line only once the raw read answered, and the row grew.
test('on: a saved reply whose only hidden line is its about tag has its closed line before the raw read answers; the read grows no row', async ({ page }) => {
  await pinExperiment(page, true);
  let land!: () => void;
  const hold = { wait: new Promise<void>((done) => { land = done; }) };
  const WORDS = 'HP_ABOUT_ONLY the beds are dug.\n\nThe mulch goes on next week.';
  const rows = [
    { role: 'user', text: 'HP_ASK the beds?', timestamp: at(0), msgId: 'hp-ab-u' },
    { role: 'assistant', timestamp: at(1), msgId: 'hp-ab', text: WORDS, about: ['mvm0n3bu-6910'], aboutTagged: true },
    { role: 'user', text: 'HP_ASK2 thanks', timestamp: at(2) },
  ];
  const { hist, errors, rawReads } = await openChat(page, rows, { 'hp-ab': `${WORDS}\n${ABOUT}` }, hold);
  const reply = hist.locator('[data-message-id="hp-ab"]');
  // From the row's first paint (QA measured 54 -> 113 px, the closed line 3.1 s after a reload): its height at
  // the frame its words first show, then through the raw read's answer.
  const first = await reply.evaluate((el) => new Promise<{ height: number; fold: boolean }>((done) => {
    const tick = () => {
      const content = el.querySelector('.session-msg-content');
      if (content?.textContent?.includes('HP_ABOUT_ONLY')) done({ height: content.getBoundingClientRect().height, fold: !!el.querySelector('[data-testid="hidden-thread-run"]') });
      else requestAnimationFrame(tick);
    };
    tick();
  }));
  expect(first.fold, 'the closed line is there at the first paint of the words').toBe(true);
  const drawn = ['words:HP_ABOUT_ONL', 'threads:Walnut hid 1 task line'];
  expect(await sequence(reply)).toEqual(drawn);
  const heightOf = async () => (await reply.locator('.session-msg-content').boundingBox())!.height;
  const heights = [first.height, await heightOf()];
  // The raw read was asked and is held: the line drawn so far is the row's own.
  await expect.poll(() => rawReads.length).toBeGreaterThan(0);
  land();
  for (let n = 0; n < 10; n++) {
    await page.waitForTimeout(150);
    heights.push(await heightOf());
  }
  expect(await sequence(reply)).toEqual(drawn);
  const said = heights.map((h) => h.toFixed(1)).join(', ');
  console.log(`[about-only] content height before and after the raw read: ${said}`);
  expect(Math.max(...heights) - Math.min(...heights), said).toBeLessThanOrEqual(2);
  // Opened, it holds the line as written once the read answered.
  await reply.getByTestId('hidden-thread-fold').getByRole('button').first().click();
  await expect(reply.getByTestId('hidden-thread-run')).toContainText(ABOUT);
  expect(errors).toEqual([]);
});

test('on: a turn just ended: the lines the read made again brings land above and leave the paragraph read in the turn\'s reply still', async ({ page }) => {
  // The raw read is made again when a turn ends: its answer lands while the reader is up in the turn's reply,
  // still drawn as it streamed. (A row whose wrapper draws no box of its own, as a live step's does, is held
  // by tests/web/late-draw-hold.test.ts: no such row is left here by the time the lines land.)
  await pinExperiment(page, true);
  const hold: { wait?: Promise<void> } = {};
  const asides: Record<string, unknown[]> = {};
  const { hist, errors, rawReads } = await openChat(page, LONG_ROWS, {}, hold, asides);
  await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
  await expect.poll(() => rawReads.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await waitForStream(page);
  // Long enough that its fifth line, at the middle, is far from the chat's end (near the end the end is followed).
  const live = Array.from({ length: 24 }, (_l, n) => `HP_LIVE ${n} a line of the running answer.`);
  await injectEvent(page, 'session:tool-use', { sessionId: MOCK_SESSION_ID, toolName: 'Bash', toolUseId: 'hp-live-tool', input: { command: 'printf HP_TOOL' }, msgId: 'hp-live-step' });
  await injectEvent(page, 'session:tool-result', { sessionId: MOCK_SESSION_ID, toolUseId: 'hp-live-tool', result: 'HP_TOOL' });
  await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: `${live.join('\n\n')}\n`, msgId: 'hp-live' });
  await expect(hist).toContainText('HP_LIVE 23', { timeout: 30_000 });
  // The reader goes up into the running answer.
  const words = live[4]!;
  await wheelToMiddle(page, hist, words);
  const before = (await readingAt(hist))!;
  expect(before.text).toBe(words);
  // The turn ends: the read made again answers late, with lines before every older row.
  let land!: () => void;
  hold.wait = new Promise<void>((done) => { land = done; });
  for (let i = 1; i <= 11; i++) asides[`hp-f${i}`] = [countOf(2, `r${i}`)];
  const readsBefore = rawReads.length;
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  await expect.poll(() => rawReads.length, { timeout: 30_000 }).toBeGreaterThan(readsBefore);
  const settled = (await readingAt(hist, words))!;
  const fromEnd = await hist.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  expect(fromEnd).toBeGreaterThan(300);
  land();
  await expect.poll(() => hist.getByTestId('hidden-asides').count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(8);
  const { worst, seen } = await worstDrift(page, hist, words, settled.line);
  const after = (await readingAt(hist, words))!;
  expect(after.scrollTop).toBeGreaterThan(settled.scrollTop + 100);
  expect(worst, seen).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test('on: after "Load earlier turns", the hidden lines of the older rows land late and the line read stays', async ({ page }) => {
  // 2026-12-12, as it was seen: open the chat, wheel up, press "Load earlier turns". The older rows came in and the
  // place was kept; their hidden lines came 0.5 to 3.1 s later and the line read went down.
  await pinExperiment(page, true);
  const hold: { wait?: Promise<void> } = {};
  // Every older answer has lines before it. The whole read reaches the newest 12 rows, all drawn, with their lines; the rows
  // before them come with a page, and their lines with a read of their own.
  const asides = Object.fromEntries(EARLIER_ROWS.filter((r) => r.role === 'assistant').map((r) => [r.msgId, [countOf(2, 'x')]]));
  const { hist, errors, rawReads } = await openChat(page, EARLIER_ROWS, {}, hold, asides, 12);
  await expect(hist).toContainText('HP_EARLY 149.2', { timeout: 30_000 });
  await expect(hist.getByTestId('hidden-asides').first()).toBeVisible({ timeout: 30_000 });
  // The reader wheels up to the first row drawn, where the older turns are offered.
  const box = (await hist.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const load = hist.getByRole('button', { name: 'Load earlier turns', exact: true });
  await expect.poll(async () => {
    await page.mouse.wheel(0, -2000);
    return load.isVisible();
  }, { timeout: 60_000, intervals: [200] }).toBe(true);
  // From here on the raw read answers late.
  let land!: () => void;
  hold.wait = new Promise<void>((done) => { land = done; });
  const readsBefore = rawReads.length;
  const drawnBefore = await hist.locator('[data-message-id]').count();
  await load.click();
  // The older rows are in, the read for them was asked and is still out, and the place the press kept has settled.
  await expect.poll(() => hist.locator('[data-message-id]').count(), { timeout: 30_000 }).toBeGreaterThan(drawnBefore);
  await expect.poll(() => rawReads.slice(readsBefore).filter((q) => new URLSearchParams(q).has('before')).length, { timeout: 15_000 }).toBeGreaterThan(0);
  let last = -1;
  await expect.poll(async () => {
    const now = await hist.evaluate((el) => el.scrollTop);
    const still = now === last;
    last = now;
    return still;
  }, { timeout: 15_000, intervals: [400] }).toBe(true);
  const before = (await readingAt(hist))!;
  expect(before.scrollTop).toBeGreaterThan(200); // rows stand above the view
  const asidesBefore = await hist.getByTestId('hidden-asides').count();
  land();
  await expect.poll(() => hist.getByTestId('hidden-asides').count(), { timeout: 15_000 }).toBeGreaterThan(asidesBefore);
  const { worst, seen } = await worstDrift(page, hist, before.text, before.line);
  const after = (await readingAt(hist, before.text))!;
  // Lines landed above the line read (the box grew and was scrolled by them), and it stayed.
  expect(after.scrollHeight).toBeGreaterThan(before.scrollHeight + 30);
  expect(after.scrollTop).toBeGreaterThan(before.scrollTop + 30);
  expect(worst, seen).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test('on: a count taller than the chat, opened at its end, starts at the top of the chat, clear of the header, and reads on downward', async ({ page }) => {
  await pinExperiment(page, true, true, undefined, { chat_glass_edges: true });
  const { hist, errors } = await openChat(page, LONG_ROWS, {}, {}, { 'hp-last': [countOf(12, 'tall', true)] });
  await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
  const last = hist.locator('[data-message-id="hp-last"]').locator('[data-testid="hidden-asides"][data-after]').getByTestId('hidden-aside-fold');
  await expect(last).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(async () => (await standing(hist, last)).gap, { timeout: 15_000 }).toBeLessThanOrEqual(2);
  await last.getByRole('button').click();
  await expect(last.getByTestId('hidden-mark')).toHaveCount(12);
  // Its own line is the first thing in the room, never above it or under the header; the rest runs on below.
  await expect.poll(async () => { const g = await standing(hist, last); return g.lineTop - g.roomTop; }, { timeout: 5_000 }).toBeLessThanOrEqual(24);
  await page.waitForTimeout(900);
  const opened = await standing(hist, last);
  expect(opened.height).toBeGreaterThan(opened.roomBottom - opened.roomTop);
  expect(opened.lineTop).toBeGreaterThanOrEqual(opened.roomTop);
  expect(opened.lineTop - opened.roomTop).toBeLessThanOrEqual(24);
  expect(opened.bottom).toBeGreaterThan(opened.roomBottom);
  // The reader is reading it now, not following the end: the way back shows, and nothing pulls the view down.
  await expect.poll(() => page.locator('.scroll-to-bottom-btn').first().evaluate((el) => el.classList.contains('visible')), { timeout: 4_000 }).toBe(true);
  await page.waitForTimeout(1200);
  expect((await standing(hist, last)).scrollTop).toBe(opened.scrollTop);
  expect(errors).toEqual([]);
});

test('on or off, any row opened at the chat\'s end stands in view: a run of tool calls, then one call\'s card', async ({ page }) => {
  // The rule is the chat's, not the hidden parts': every row that opens (aria-expanded) gets it.
  await pinExperiment(page, false, true, undefined, { chat_glass_edges: true });
  const run = { role: 'assistant', text: '', timestamp: at(30), msgId: 'hp-run', tools: Array.from({ length: 6 }, (_, t) => ({ name: 'Read', toolUseId: `tu-hp-run-${t}`, input: { file_path: `/tmp/hp-fixture/file-${t}.txt` }, result: Array.from({ length: 40 }, (_l, k) => `HP_OUT ${t}.${k} a line of the tool's output`).join('\n') })) };
  const { hist, errors } = await openChat(page, [...LONG_ROWS, run]);
  await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
  const closedRun = hist.locator('.tool-run-row').filter({ has: page.locator(':scope > .tool-run-toggle[aria-expanded="false"]') }).last();
  await expect(closedRun).toHaveCount(1, { timeout: 30_000 });
  // Named once, so it is still this row after it has opened.
  await closedRun.evaluate((el) => el.setAttribute('data-hp-row', 'run'));
  const row = hist.locator('[data-hp-row="run"]');
  await expect.poll(async () => (await standing(hist, row)).gap, { timeout: 15_000 }).toBeLessThanOrEqual(2);
  const closed = await standing(hist, row);
  await row.locator(':scope > .tool-run-toggle').click();
  await expect(row.locator(':scope > .tool-run-toggle')).toHaveAttribute('aria-expanded', 'true');
  // Whole in the room, or (taller than the room) its line at the room's top.
  const inView = (g: Awaited<ReturnType<typeof standing>>) => g.lineTop >= g.roomTop && (g.bottom <= g.roomBottom || g.lineTop - g.roomTop <= 24);
  await expect.poll(async () => inView(await standing(hist, row)), { timeout: 5_000 }).toBe(true);
  const opened = await standing(hist, row);
  expect(opened.height).toBeGreaterThan(closed.height + 40);
  expect(opened.scrollTop).toBeGreaterThan(closed.scrollTop);
  // One call inside the run: its card is the row, not the run around it.
  const closedCard = row.locator('.chat-tool-block').filter({ has: page.locator(':scope > .chat-tool-block-header[aria-expanded="false"]') }).last();
  if (await closedCard.count()) {
    await closedCard.evaluate((el) => el.setAttribute('data-hp-row', 'card'));
    const card = hist.locator('[data-hp-row="card"]');
    await expect.poll(async () => (await standing(hist, card)).gap, { timeout: 5_000 }).toBeLessThanOrEqual(80);
    const before = await standing(hist, card);
    await card.locator(':scope > .chat-tool-block-header').click();
    await expect(card.locator(':scope > .chat-tool-block-header')).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => inView(await standing(hist, card)), { timeout: 5_000 }).toBe(true);
    expect((await standing(hist, card)).height).toBeGreaterThan(before.height + 40);
  }
  expect(errors).toEqual([]);
});

/**
 * What opens in a chat row with no fold line of its own. The chat learns that something opened from
 * the store every row disclosure keeps its state in (row-disclosure.ts), never from how its control
 * is marked up, so each of these stands in view as a fold line does.
 * 2026-12-08: "Show diff (N lines)" in an Edit card and "Walnut added N" under a message opened
 * under the box you type in; a details block did too.
 */
const diffSide = (tag: string) => Array.from({ length: 60 }, (_l, k) => `const HP_${tag}_${k} = ${k};`).join('\n');
/** A note of Walnut's own that rides with his words (src/lib/history-walnut-riders.ts): folded behind "Walnut added N" when he turned its notes off. */
const RIDER = '<walnut-message kind="notification" from="Walnut" outcome="status" note="automated Walnut status notice">\nHP_RIDER_BODY the task moved to review.\n</walnut-message>';
/** `before`: the fold lines to open first, each by a reader's click (they are fold lines: each stands in view by itself); `hover`: what shows the control (a message's own line shows under the pointer). */
const OPENS: { name: string; row: Record<string, unknown>; ui?: Record<string, unknown>; before?: string[]; hover?: string; control: string; opened: string; around: string }[] = [
  {
    name: 'the long diff of an Edit card ("Show diff")',
    before: ['.tool-run-row > .tool-run-toggle[aria-expanded="false"]'],
    row: { role: 'assistant', text: '', timestamp: at(30), msgId: 'hp-open', tools: [{ name: 'Edit', toolUseId: 'tu-hp-edit', input: { file_path: '/tmp/hp-fixture/long.ts', old_string: diffSide('OLD'), new_string: diffSide('NEW') }, result: 'The file /tmp/hp-fixture/long.ts has been updated.' }] },
    control: '.edit-diff-expand', opened: '.edit-diff-pre', around: '.chat-tool-block',
  },
  {
    name: 'a details block (a note\'s "Envelope details")',
    row: { role: 'user', text: NOTE, timestamp: at(30), msgId: 'hp-open' },
    before: ['.tool-run-row > .tool-run-toggle[aria-expanded="false"]', '.op-card-main[aria-expanded="false"]'],
    control: 'details.provenance-details > summary', opened: 'details.provenance-details[open] .provenance-ids', around: 'details.provenance-details',
  },
  {
    name: 'what Walnut added after his words ("Walnut added 1")',
    row: { role: 'user', text: `HP_ADDED_WORDS and what came with it?\n\n${RIDER}`, timestamp: at(30), msgId: 'hp-open' },
    ui: { show_walnut_additions: false },
    hover: '[data-message-id="hp-open"] .session-msg-user',
    control: '[data-testid="walnut-added-toggle"]', opened: '[data-testid="session-rider-row"]', around: '[data-message-id="hp-open"]',
  },
];
for (const kind of OPENS) {
  test(`on or off, what opens with no fold line of its own stands in view at the chat's end: ${kind.name}`, async ({ page }) => {
    // What this browser last read of "Always show what Walnut added" (useShowWalnutAdditions.ts), so the first draw is the folded one.
    if (kind.ui?.show_walnut_additions === false) await page.addInitScript(() => { try { localStorage.setItem('walnut:show-walnut-additions', '0'); } catch { /* none */ } });
    await pinExperiment(page, false, true, undefined, { chat_glass_edges: true }, kind.ui);
    const { hist, errors } = await openChat(page, [...LONG_ROWS, kind.row]);
    await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
    const control = hist.locator(kind.control).last();
    for (const line of kind.before ?? []) {
      if (await control.count()) break;
      const fold = hist.locator(line).last();
      await fold.waitFor({ timeout: 5_000 }).catch(() => {});
      if (await fold.count()) await fold.click();
    }
    await expect(control).toHaveCount(1, { timeout: 30_000 });
    const around = hist.locator(kind.around).last();
    // The reader follows the chat's end (a fold line opened on the way leaves a few px under it), and the control is in view.
    await page.locator('.scroll-to-bottom-btn.visible').first().click({ timeout: 2_000 }).catch(() => {});
    await expect.poll(async () => (await standing(hist, around)).gap, { timeout: 15_000 }).toBeLessThanOrEqual(80);
    await (kind.hover ? hist.locator(kind.hover).last() : around).hover();
    const closed = await standing(hist, around);
    // A message's own line shows only under the pointer, and the chat can settle between the
    // pointer's move and its press: there the keyboard, a reader's way too. Any other control is clicked.
    if (kind.hover) await control.click({ timeout: 5_000 }).catch(() => control.press('Enter'));
    else await control.click();
    const opened = hist.locator(kind.opened).last();
    await expect(opened).toBeVisible({ timeout: 10_000 });
    // Whole in the room, above the box you type in; or, taller than the room, from its own line at the room's top.
    const inView = (g: Awaited<ReturnType<typeof standing>>) => g.lineTop >= g.roomTop - 1 && (g.bottom <= g.roomBottom || g.lineTop - g.roomTop <= 24);
    await expect.poll(async () => inView(await standing(hist, around)), { timeout: 5_000 }).toBe(true);
    const what = await standing(hist, opened);
    expect(Math.min(what.bottom, what.roomBottom) - Math.max(what.top, what.roomTop), 'what opened shows in the room').toBeGreaterThan(Math.min(what.height, 40) - 1);
    expect((await standing(hist, around)).height).toBeGreaterThan(closed.height + 20);
    // Nothing pulls the view away afterwards.
    const at1 = (await standing(hist, around)).scrollTop;
    await page.waitForTimeout(900);
    expect((await standing(hist, around)).scrollTop).toBe(at1);
    expect(errors).toEqual([]);
  });
}

test('on or off, a waiting permission card folded to one line and shown again stands in view at the chat\'s end', async ({ page }) => {
  // 2026-12-14, review: its state is true while it is folded, so "Show" read as a close and the
  // card opened under the box you type in.
  await pinExperiment(page, false, true, undefined, { chat_glass_edges: true });
  const { hist, errors } = await openChat(page, LONG_ROWS);
  await expect(hist).toContainText('HP_LAST the last answer.', { timeout: 30_000 });
  const command = Array.from({ length: 8 }, (_l, k) => `echo HP_PERM_STEP_${k}`).join(' && \\\n  ');
  await injectEvent(page, 'session:permission-request', { sessionId: MOCK_SESSION_ID, requestId: 'hp-perm-1', toolName: 'Bash', input: { command, description: 'HP_PERM runs eight steps' } });
  const card = hist.locator('[data-request-id="hp-perm-1"]');
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.getByTestId('permission-request-close').click();
  await expect(hist.getByTestId('permission-request-folded')).toHaveCount(1);
  await page.locator('.scroll-to-bottom-btn.visible').first().click({ timeout: 2_000 }).catch(() => {});
  await expect.poll(async () => (await standing(hist, card)).gap, { timeout: 15_000 }).toBeLessThanOrEqual(80);
  const folded = await standing(hist, card);
  await hist.getByTestId('permission-request-show').click();
  await expect(hist.getByTestId('permission-request-folded')).toHaveCount(0);
  const inView = (g: Awaited<ReturnType<typeof standing>>) => g.top >= g.roomTop - 1 && (g.bottom <= g.roomBottom || g.top - g.roomTop <= 24);
  await expect.poll(async () => inView(await standing(hist, card)), { timeout: 5_000 }).toBe(true);
  expect((await standing(hist, card)).height).toBeGreaterThan(folded.height + 40);
  expect(errors).toEqual([]);
});

test('on: a reply drawn in two pieces (its words, then its calls in a run) shows its lines once, above its words', async ({ page }) => {
  // Review 2026-12-05: the words and the run of calls both asked for the row's lines, by the id they share.
  await pinExperiment(page, true);
  const rows = [
    { role: 'user', text: 'HP_ASK where is the line?', timestamp: at(0), msgId: 'hp-u1' },
    { role: 'assistant', timestamp: at(1), msgId: 'hp-t1', text: 'HP_T_WORDS let me look.', tools: [{ name: 'Bash', toolUseId: 'tu-hp-1', input: { command: 'ls' }, result: 'a.txt' }] },
    { role: 'assistant', timestamp: at(2), msgId: 'hp-t2', text: '', tools: [{ name: 'Bash', toolUseId: 'tu-hp-2', input: { command: 'cat a.txt' }, result: 'hello' }] },
    { role: 'assistant', timestamp: at(3), msgId: 'hp-t3', text: 'HP_T_DONE it holds one line.' },
  ];
  const asides = {
    'hp-t1': [{ who: 'engine', kind: 'lines', text: 'HP_FIRST_ROW last-prompt', count: 1 }],
    'hp-t2': [{ who: 'engine', kind: 'lines', text: 'HP_SECOND_ROW api-request-blob', count: 1 }],
    'hp-t3': [{ who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":9000}', after: true }],
  };
  const { hist, errors } = await openChat(page, rows, {}, {}, asides);
  await expect(hist).toContainText('HP_T_DONE', { timeout: 30_000 });
  await expect(hist.locator('[data-testid="hidden-asides"][data-after]')).toHaveCount(1, { timeout: 30_000 });
  // Open every fold of the chat's own (a turn's steps, the words on the way), so each row is on screen.
  for (let n = 0; n < 8; n++) {
    const closed = hist.locator('.tool-run-toggle[aria-expanded="false"]:not(.process-fold--hidden *)').first();
    if (await closed.count() === 0) break;
    await closed.click();
  }
  await expect(hist).toContainText('HP_T_WORDS');
  // Each row's lines stand once, whatever pieces the row was drawn in; the lines after the last row once.
  await expect(hist.locator('[data-testid="hidden-aside"]', { hasText: 'HP_FIRST_ROW' })).toHaveCount(1);
  await expect(hist.locator('[data-testid="hidden-aside"]', { hasText: 'HP_SECOND_ROW' })).toHaveCount(1);
  await expect(hist.locator('[data-testid="hidden-asides"][data-after]')).toHaveCount(1);
  // The first row's lines stand above its words, never above the run its calls went to.
  const above = await hist.locator('[data-testid="hidden-aside"]', { hasText: 'HP_FIRST_ROW' }).evaluate((el) => {
    const words = [...document.querySelectorAll('.markdown-body')].find((w) => w.textContent?.includes('HP_T_WORDS'));
    return !!words && (el.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  expect(above).toBe(true);
  expect(errors).toEqual([]);
});

test('on: when a turn ends, the lines the engine wrote after its last row show under it without a reload', async ({ page }) => {
  await pinExperiment(page, true);
  const rows = [...ASIDE_ROWS];
  const asides: Record<string, unknown[]> = { 'hp-1': ASIDES['hp-1']! };
  const { hist, errors, rawReads } = await openChat(page, rows, {}, {}, asides);
  await expect(hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides')).toHaveCount(1, { timeout: 30_000 });
  await waitForStream(page);
  // A turn runs: its reply streams, then is saved. The engine writes how long it took after the
  // reply, with no row changing; the next raw read carries it on the new last row.
  await injectEvent(page, 'session:text-delta', { sessionId: MOCK_SESSION_ID, delta: 'HP_A_LIVE the turn\'s answer.\n', msgId: 'hp-live' });
  await expect(hist).toContainText('HP_A_LIVE', { timeout: 30_000 });
  rows.push({ role: 'assistant', timestamp: at(9), msgId: 'hp-live', text: 'HP_A_LIVE the turn\'s answer.' });
  const before = rawReads.length;
  await injectEvent(page, 'session:result', { sessionId: MOCK_SESSION_ID, result: 'done', isError: false });
  await injectEvent(page, 'session:batch-completed', { sessionId: MOCK_SESSION_ID, count: 1 });
  // The saved row is read first, and that read holds nothing after it: the engine has not written yet.
  await expect(hist.locator('[data-msg-index] .session-msg', { hasText: 'HP_A_LIVE' })).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => rawReads.length, { timeout: 30_000 }).toBeGreaterThan(before);
  const after = hist.locator('[data-testid="hidden-asides"][data-after]');
  await expect(after).toHaveCount(0);
  // Now the engine writes how long the turn took. No row changes: only the read made again after
  // a turn's end can bring it.
  const readsThen = rawReads.length;
  asides['hp-live'] = [{ who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":61000}', after: true }];
  await expect(after).toHaveCount(1, { timeout: 30_000 });
  expect(await asideWords(after)).toEqual(['engine | Claude Code: turn duration | \u00b7 1m 1s \u00b7 not seen by the model']);
  expect(rawReads.length).toBeGreaterThan(readsThen);
  expect(errors).toEqual([]);
});

test('on, only Walnut\'s: the engine\'s lines are not drawn, Walnut\'s note stays where it stands', async ({ page }) => {
  await pinExperiment(page, true, true, false);
  const { hist, errors } = await openChat(page, ASIDE_ROWS, {}, {}, ASIDES);
  await expect(hist).toContainText('HP_A_TWO', { timeout: 30_000 });
  const next = hist.locator('[data-message-id="hp-u2"]').getByTestId('hidden-asides');
  await expect(next).toHaveCount(1, { timeout: 30_000 });
  // The setting is read with the config: until then the engine's lines may be on screen.
  await expect(hist.locator('[data-testid="hidden-aside"][data-who="engine"]')).toHaveCount(0, { timeout: 30_000 });
  expect(await asideWords(next)).toEqual(['walnut | Walnut: note for the agent only | \u00b7 seen by the model']);
  // A place that held only the engine's lines draws nothing at all.
  await expect(hist.locator('[data-message-id="hp-1"]').getByTestId('hidden-asides')).toHaveCount(0);
  await expect(hist.locator('[data-message-id="hp-2"]').getByTestId('hidden-asides')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/hidden-asides-walnut-only.png`, clip: (await hist.boundingBox())! }).catch(() => {});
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
  await expect(hist.getByTestId('hidden-asides')).toHaveCount(0);
  await expect(one).not.toContainText('walnut-card');
  expect(rawReads).toEqual([]);
  expect(errors).toEqual([]);
});
