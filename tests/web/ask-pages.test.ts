/**
 * A task's asks are pages, one shown at a time (web/src/components/actions/ask-pages.ts; since
 * 2026-11-20). At most one decision is on screen, arrows move to the previous or next one, and each
 * page holds only its own ask's title, description and options, so separate asks are never mixed.
 * The page logic, and the source rules that keep every place on one page at a time:
 *   - the block draws ONE AskCard, never a list of them, and no "N more" expander
 *   - each page is answered on its own: no card sends several asks' answers in one go
 *   - its arrows have names, and the place is said through one live line that stays
 *   - an answered page stays, marked, until no open ask is left; a later ask starts afresh
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Task } from '@open-walnut/core';
import type { ActionItem } from '@open-walnut/user-status';
import { tasksHeard } from '../../web/src/api/task-heard';
import { fetchTask, fetchTaskList, fetchTasksByIds } from '../../web/src/api/tasks';
import { answeredMarksOf, anyOpen, liveMarks, markAskAnswered, movesOn, noteAsksNow, pageIndex, pagesOf, standOn, standsNoMore, type AnsweredAsk } from '../../web/src/components/actions/ask-pages';

afterEach(() => { vi.unstubAllGlobals(); });

const WEB = join(__dirname, '../../web/src/components/actions');
const read = (f: string) => readFileSync(join(WEB, f), 'utf8');
const item = (id: string, kind: ActionItem['kind'] = 'ask'): ActionItem => ({ id, kind, summary: `Question ${id}?` } as ActionItem);
const answered = (it: ActionItem, index: number, peers: string[], said?: string): AnsweredAsk => ({ item: it, index, peers, ...(said ? { said } : {}) });

describe('ask pages', () => {
  const [a, b, c] = [item('a', 'letter'), item('b', 'ask'), item('c', 'choice')];

  it('a page answered here keeps its place after the status drops it', () => {
    const marks = { a: answered(a, 0, ['b', 'c'], 'Water at dawn') };
    expect(pagesOf([b, c], marks).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(pagesOf([a, b, c], marks).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    // In the middle, and past the end of a shorter list.
    expect(pagesOf([a, c], { b: answered(b, 1, ['a', 'c']) }).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(pagesOf([a], { c: answered(c, 2, ['a', 'b']) }).map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('an answered page leaves with the asks it was shown with: a later ask starts afresh', () => {
    const later = item('d');
    expect(pagesOf([later], { a: answered(a, 0, ['b', 'c']) }).map((p) => p.id)).toEqual(['d']);
    expect(pagesOf([], { a: answered(a, 0, ['b']) })).toEqual([]);
  });

  it('the page shown: the kept one, else the one now at its place, never past the end', () => {
    expect(pageIndex(['a', 'b', 'c'], undefined)).toBe(0);
    expect(pageIndex(['a', 'b', 'c'], { id: 'c', index: 2 })).toBe(2);
    // Reordered by a push: it follows its ask.
    expect(pageIndex(['c', 'a', 'b'], { id: 'b', index: 1 })).toBe(2);
    // Its ask left: the one now at its place, or the last.
    expect(pageIndex(['a', 'c'], { id: 'b', index: 1 })).toBe(1);
    expect(pageIndex(['a'], { id: 'c', index: 2 })).toBe(0);
    expect(pageIndex([], { id: 'a', index: 0 })).toBe(0);
  });

  it('a place that leaves some asks out never gets them back as kept pages', () => {
    // The session's top leaves out the asks that are threads; one answered on the row stays out there.
    const notThreads = (it: ActionItem) => it.id !== 'a';
    expect(pagesOf([b, c], { a: answered(a, 0, ['b', 'c'], 'Water at dawn') }, notThreads).map((p) => p.id)).toEqual(['b', 'c']);
    expect(pagesOf([c], { b: answered(b, 1, ['a', 'c']) }, notThreads).map((p) => p.id)).toEqual(['b', 'c']);
  });

  it('a mark holds only for the ask it answered: reworded, or asked again after it left, it is open', () => {
    const mark = answered(a, 0, ['b'], 'Publish');
    expect(Object.keys(liveMarks([a, b], { a: mark }))).toEqual(['a']);
    // Still gone from the status: kept.
    expect(Object.keys(liveMarks([b], { a: { ...mark, gone: 'drawn' } }))).toEqual(['a']);
    // The same id with new words.
    expect(liveMarks([{ ...a, summary: 'Publish it on Monday?' }, b], { a: mark })).toEqual({});
    expect(liveMarks([{ ...a, detail: 'Now with the photos.' } as ActionItem, b], { a: mark })).toEqual({});
    // The same id back after the status dropped it.
    expect(liveMarks([a, b], { a: { ...mark, gone: 'drawn' } })).toEqual({});
    // A single ask reworded: the block shows it open, never an all-answered nothing.
    const reworded = [{ ...a, summary: 'Publish it on Monday?' }];
    expect(anyOpen(pagesOf(reworded, liveMarks(reworded, { a: mark })), liveMarks(reworded, { a: mark }))).toBe(true);
  });

  it('the same words asked anew are open, though no block saw them leave: a later start, or another close that left them', () => {
    const asked = (more: object): ActionItem => ({ ...a, ...more } as ActionItem);
    const first = { since: '2026-12-30T08:00:00.000Z' }, mark = answered(asked(first), 0, [], 'Publish');
    expect(Object.keys(liveMarks([asked(first)], { a: mark })), 'the same one, waiting for his words to be read').toEqual(['a']);
    expect(liveMarks([asked({ since: '2026-12-30T09:00:00.000Z' })], { a: mark })).toEqual({});
    const left = answered(asked({ hold: 'hold-aaaaaaaaaaaa' }), 0, [], 'Done');
    expect(Object.keys(liveMarks([asked({ hold: 'hold-aaaaaaaaaaaa' })], { a: left }))).toEqual(['a']);
    expect(liveMarks([asked({ hold: 'hold-bbbbbbbbbbbb' })], { a: left })).toEqual({});
    // One of an older server says neither.
    expect(Object.keys(liveMarks([a], { a: mark }))).toEqual(['a']);
  });

  it('with every page answered there is nothing to show', () => {
    expect(anyOpen([a, b], { a: answered(a, 0, ['b']) })).toBe(true);
    expect(anyOpen([a, b], { a: answered(a, 0, ['b']), b: answered(b, 1, ['a']) })).toBe(false);
  });
});

// 2026-12-01, a walk on a copy of real data: an ask answered on the thread card that held it came
// back under the task's row as an open card, because only the task's own block wrote the mark.
describe('an ask answered on its thread card is answered in the task\'s block too', () => {
  const ask = { id: 'ask-seed01', kind: 'ask', summary: 'Sow the beans this week?', detail: 'The soil is warm.', threadId: 'th-aaaa0001' } as ActionItem;
  const other = item('letter-1', 'letter');
  const open = (task: string, items: ActionItem[]) => { const marks = liveMarks(items, answeredMarksOf(task)); return anyOpen(pagesOf(items, marks), marks); };

  it('the mark holds when the status then shows the same ask without its thread, and nothing is open', () => {
    markAskAnswered('task-bean1', ask, [ask], 'This week');
    const { threadId: _gone, ...plain } = ask as ActionItem & { threadId?: string };
    expect(answeredMarksOf('task-bean1')['ask-seed01']).toMatchObject({ said: 'This week', index: 0, peers: [] });
    expect(open('task-bean1', [plain as ActionItem])).toBe(false);
  });

  it('another ask of the task stays open, and the same ask reworded is a new one', () => {
    markAskAnswered('task-bean2', ask, [ask, other]);
    expect(open('task-bean2', [ask, other])).toBe(true);
    expect(pagesOf([ask, other], liveMarks([ask, other], answeredMarksOf('task-bean2'))).map((p) => p.id)).toEqual(['ask-seed01', 'letter-1']);
    expect(open('task-bean2', [{ ...ask, summary: 'Sow the beans next week instead?' }])).toBe(true);
  });

  it('a send that failed takes the mark off again, and only its own', () => {
    const undo = markAskAnswered('task-bean3', ask, [ask]);
    expect(open('task-bean3', [ask])).toBe(false);
    undo();
    expect(open('task-bean3', [ask])).toBe(true);
    const first = markAskAnswered('task-bean3', ask, [ask]);
    markAskAnswered('task-bean3', ask, [ask], 'Next week');
    first();
    expect(answeredMarksOf('task-bean3')['ask-seed01']?.said).toBe('Next week');
  });

  it('dropped by a status no block drew, then asked again in the same words (he took his answer back): it is open', () => {
    markAskAnswered('task-bean4', ask, [ask], 'This week');
    noteAsksNow('task-bean4', [ask]);
    expect(open('task-bean4', [ask]), 'his words are on their way').toBe(false);
    noteAsksNow('task-bean4', []);
    noteAsksNow('task-bean4', [ask]);
    expect(open('task-bean4', [ask])).toBe(true);
  });

  it('a status heard before the rows are drawn anew: the older rows still hold the ask, and it stays answered', () => {
    const at = (rows: ActionItem[]) => { noteAsksNow('task-bean5', rows, 'drawn'); return open('task-bean5', rows); };
    markAskAnswered('task-bean5', ask, [ask], 'This week');
    noteAsksNow('task-bean5', []);
    expect(open('task-bean5', [ask]), 'drawn from the older rows').toBe(false);
    expect(at([ask]), 'and once that drawing is told').toBe(false);
    // The rows caught up, and then hold it again: asked again.
    at([]);
    expect(at([ask])).toBe(true);
  });

  // 2026-12-31: an event is missed while the link is down, and the question asked again in the same words stayed answered for hours.
  it('dropped, then asked again while the link was down: the read after it says so, the full list or one by its id', async () => {
    for (const [i, read] of [() => fetchTaskList(), () => fetchTasksByIds(['t']), () => fetchTask('t')].entries()) {
      const id = `task-missed${i}`, row = { id, title: 'Beans', user_status: { state: 'needs', actions: [ask] } };
      markAskAnswered(id, ask, [ask], 'This week');
      tasksHeard([{ id, user_status: { state: 'waiting', actions: [] } } as unknown as Task]);
      expect(open(id, [ask])).toBe(false);
      vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(String(url).includes('/api/tasks/') ? { task: row } : { tasks: [row] }), { status: 200, headers: { 'content-type': 'application/json' } }));
      await read();
      expect(open(id, [ask])).toBe(true);
    }
  });

  it('a read asked for before he answered, or before the status dropped it, brings nothing back', () => {
    const before = performance.now() - 5;
    markAskAnswered('task-late', ask, [ask], 'This week');
    noteAsksNow('task-late', [], 'heard', before);
    expect(answeredMarksOf('task-late')['ask-seed01']?.gone, 'from before he was asked').toBeUndefined();
    noteAsksNow('task-late', []);
    noteAsksNow('task-late', [ask], 'heard', before);
    expect(open('task-late', [ask])).toBe(false);
    noteAsksNow('task-late', [ask]);
    expect(open('task-late', [ask])).toBe(true);
  });

  it('every status an event brings is told there too, before anything else is made of the event', () => {
    const hook = readFileSync(join(WEB, '../../hooks/useTasks.ts'), 'utf8');
    expect(hook).toMatch(/const heardHere = .*tasksHeard\(\[task\]\)/);
    // The import, and the one function every handler of an event goes through.
    expect(hook.match(/\bforThisWindow\b/g)).toHaveLength(2);
    expect(hook.match(/\bheardHere\(raw\)/g)).toHaveLength(3);
  });

  it('his answer taken back takes its mark off, whatever a status said of it meanwhile, and never a later answer\'s', () => {
    const undo = markAskAnswered('task-undo', ask, [ask], 'This week');
    noteAsksNow('task-undo', []);
    undo();
    expect(answeredMarksOf('task-undo')).toEqual({});
    const older = markAskAnswered('task-undo', ask, [ask], 'This week');
    markAskAnswered('task-undo', ask, [ask], 'Next week');
    noteAsksNow('task-undo', []);
    older();
    expect(answeredMarksOf('task-undo')['ask-seed01']?.said).toBe('Next week');
  });

  it('the thread card answers a held ask through that mark', () => {
    const card = readFileSync(join(WEB, '../org/ThreadAskCard.tsx'), 'utf8');
    expect(card).toMatch(/askSlot: \{ onAnswer: alone \? wentAlone : answeredHeld\b/);
    expect(card).toMatch(/const answeredHeld = [\s\S]{0,400}markAskAnswered\(task\.id, item, items, said\)[\s\S]{0,200}if \(failure\) unmark\(\)/);
  });
});

describe('the block shows one ask at a time', () => {
  const block = read('ActionNeeded.tsx');
  const body = /export const ActionNeeded = memo\(function ActionNeeded[\s\S]*$/.exec(block)?.[0] ?? '';

  it('draws one AskCard, from its pages, with no list and no "N more"', () => {
    expect(body).toMatch(/all = task\.user_status\?\.actions \?\? \[\], book = useAskPages\(task\.id, all, accepts, block\)/);
    expect(body.match(/<AskCard\b/g)).toHaveLength(1);
    expect(body).not.toMatch(/\.map\([^)]*\)\s*=>\s*\(?\s*<AskCard\b/);
    expect(block).not.toMatch(/action-needed-more|STRIP_LINES|restShown/);
  });

  it('its arrows have names, and its place is said through one live line that stays', () => {
    const pager = read('AskPager.tsx');
    expect(pager).toMatch(/aria-label="Previous decision"/);
    expect(pager).toMatch(/aria-label="Next decision"/);
    expect(body).toMatch(/aria-live="polite"[^>]*>\s*\{count > 1 \? `Decision \$\{index \+ 1\} of \$\{count\}/);
    // The live line is outside the keyed card, so it is not made anew on each page.
    expect(body.indexOf('aria-live="polite"')).toBeLessThan(body.indexOf('<AskCard'));
  });

  it('a late failure never pulls him off the page he is on, and the place says what was not sent', () => {
    const pages = read('ask-pages.ts');
    const reopen = /const reopen = useLeanCallback\([\s\S]*?\}, \[\]\);/.exec(pages)?.[0] ?? '';
    expect(reopen).toMatch(/write\(\{ \.\.\.now, answered: rest \}\)/);
    expect(reopen).not.toMatch(/at:/);
    expect(body).toMatch(/<AskPager index=\{index\} count=\{count\} unsent=\{unsent\}/);
    expect(read('AskPager.tsx')).toMatch(/not sent/);
  });

  it('a swipe pages only for a finger, and never over selected words', () => {
    const pager = read('AskPager.tsx');
    expect(pager).toMatch(/e\.pointerType !== 'touch'/);
    expect(pager).toMatch(/window\.getSelection\(\)\?\.toString\(\)/);
  });

  it('each page answers on its own: an answer marks its own ask, never several', () => {
    expect(body).toMatch(/book\.answer\(item, said\)/);
    expect(body).not.toMatch(/pages\.(forEach|map)\([^)]*\)\s*=>\s*book\.answer/);
    expect(read('ask-pages.ts')).toMatch(/answered: \{ \.\.\.now\.answered, \[item\.id\]:/);
  });
});

describe('a card\'s buttons come before its box', () => {
  // Since 2026-11-20 the answer buttons sit above the text box. Every place draws its ask in
  // .ask-card-answer (ask-card.css), so one order rule holds for all of them.
  const css = readFileSync(join(WEB, 'ask-card.css'), 'utf8');
  const orderOf = (sel: RegExp) => Number((css.match(sel) ?? [])[1]);
  it('the buttons\' order is below the box\'s, and the pager and Snooze come after the box', () => {
    const words = orderOf(/\.ask-card-answer \.org-answer-words \{ order: (\d+);/);
    const buttons = orderOf(/\.ask-card-answer :is\(\.btn, \.org-answer-check, \.approval-actions\):not\([^)]*\)[^{]*\{ order: (\d+);/);
    const tools = orderOf(/\.ask-card-answer \.ask-card-tools \{ order: (\d+);/);
    expect(buttons).toBeLessThan(words);
    expect(tools).toBeGreaterThan(words);
  });
});

describe('the phone draws the same card, one page at a time', () => {
  const swift = readFileSync(join(__dirname, '../../ios-native/Walnut/Views/Tasks/ActionNeededView.swift'), 'utf8');

  it('one page from ActionNeededModel.pages, never a list of every ask', () => {
    expect(swift).toMatch(/ActionNeededModel\.pages\(items, answered: marks\)/);
    expect(swift).toMatch(/ActionNeededModel\.liveMarks\(items, answered: answered\)/);
    expect(swift).not.toMatch(/ForEach\(shown\)/);
    expect(swift).toMatch(/line\(item, index: index, count: pages\.count\)/);
  });

  it('pages by its arrows only: no swipe until one is proven not to set off the row\'s own swipes', () => {
    // A full swipe right on a board row marks its task Done (BoardRowGestures), and a leftward drag
    // closes the Tasks drawer: a page swipe on the card must not reach either (not proven yet).
    expect(swift).not.toMatch(/DragGesture/);
    expect(swift).toMatch(/swipe \(the web's\) waits until it is\s*\n\s*\/\/ proven on the simulator/);
  });

  it('its arrows have names and the place is said', () => {
    expect(swift).toMatch(/accessibilityLabel\("Previous decision"\)/);
    expect(swift).toMatch(/accessibilityLabel\("Next decision"\)/);
    expect(swift).toMatch(/AccessibilityNotification\.Announcement\(ActionNeededModel\.placeText/);
  });

  it('the look: the family frosted card, the dot, quiet keys', () => {
    // The phone's one card (standard.md, iOS column): frosted for a card that asks, no corner of its own.
    expect(swift).toMatch(/\.walnutCard\(frosted: true\)/);
    expect(swift).not.toMatch(/\.ultraThinMaterial|cornerRadius:/);
    expect(swift).toMatch(/Circle\(\)[\s\S]{0,200}Theme\.warning[\s\S]{0,200}\.frame\(width: 7, height: 7\)/);
    expect(swift).not.toMatch(/\.buttonStyle\(\.bordered(Prominent)?\)/);
  });

  it('an answered page stays marked; a failed one opens again', () => {
    expect(swift).not.toMatch(/sent\.insert|sent\.remove/);
    expect(swift).toMatch(/markAnswered\(item, said: o\.label\)/);
    expect(swift).toMatch(/reopen\(item\)/);
  });
});

describe('the phone\'s cards take the button family', () => {
  // The web's ask-card.css and "The button family" in walnut-ui-requirements/standard.md: options
  // as full-width rows, the recommended one blue, at most one blue key a card, every other key
  // grey, the box under the keys, then the tools (pager, Snooze, pin) at the right.
  const IOS = join(__dirname, '../../ios-native/Walnut');
  const ask = readFileSync(join(IOS, 'Views/Tasks/ActionNeededView.swift'), 'utf8');
  const threads = readFileSync(join(IOS, 'Views/Org/OrgThreadsView.swift'), 'utf8');
  const card = /struct OrgThreadCard: View \{[\s\S]*?\n\}\n/.exec(threads)?.[0] ?? '';

  it('one home for the look: the phone button family, no style of its own', () => {
    // standard.md, "The phone (iOS column)": every key, option row and tool is WalnutButtonStyle.
    for (const src of [ask, card]) {
      expect(src).not.toMatch(/:\s*(Primitive)?ButtonStyle\b/);
      expect(src).not.toMatch(/\.buttonStyle\(\.(bordered|borderedProminent|borderless)\)/);
      expect(src).toMatch(/WalnutMenuLabel\(title: /);
    }
    expect(existsSync(join(IOS, 'Views/Shared/AskCardKeys.swift'))).toBe(false);
    // The words box is the one message box's corner.
    expect(readFileSync(join(IOS, 'Views/Shared/ReplyBox.swift'), 'utf8')).toMatch(/MessageBoxGround\(edge: edge\)/);
    expect(readFileSync(join(IOS, 'Views/Shared/VoiceInputControls.swift'), 'utf8')).toMatch(/case \.filled: MessageBox\.shape\.fill\(MessageBox\.ground\)/);
  });

  it('options are rows, and each card has at most one blue key', () => {
    expect(ask).toMatch(/WalnutOptionLabel\(label: o\.label, detail: o\.detail, recommended: o\.recommended == true\)\s*\}\s*\.buttonStyle\(\.walnut\(\.option\(recommended: o\.recommended == true\)\)\)/);
    // Before he picks no row of a decision is filled, the recommended one says so by its word alone; the one he took is filled, with its tick (OrgChoiceAnswered).
    // One drawing for a thread's card on its page and in the chat (OrgOptionButtons).
    const options = readFileSync(join(IOS, 'Views/Org/OrgOptionButtons.swift'), 'utf8');
    expect(card).toMatch(/OrgOptionButtons\(choices: choices, /);
    expect(options).toMatch(/WalnutOptionLabel\(label: o\.label, detail: o\.detail, recommended: o\.recommended == true\)\s*\}\s*\.buttonStyle\(\.walnut\(\.option\(recommended: o\.id == taken\)\)\)/);
    // One main action: an approval's Review; a thread's Acknowledge, only on a card with no choices.
    expect(ask.match(/\.walnut\(\.primary/g)).toHaveLength(1);
    expect(ask).toMatch(/Button\("Review"\)[^\n]*\n\s*\.buttonStyle\(\.walnut\(\.primary, size: \.small\)\)/);
    // The card's own key sends what OrgThreadEntries.cardAck says (the close, or "Acknowledge all · N");
    // a done thread's (OrgThreadDoneKind) is the quiet one, as on the web: never a second blue key.
    expect(card.match(/\.walnut\((?:quiet \? \.secondary : )?\.primary/g)).toHaveLength(1);
    expect(card).toMatch(/(?:onEdit|\(onCardAck \?\? onEdit\))\(cardAck\.edit\)[^\n]*\n\s*\.buttonStyle\(\.walnut\(quiet \? \.secondary : \.primary, size: \.small/);
    // A card in progress or on its way has Follow up alone (OrgThreadTriage.showsAcknowledge, 2026-12-01).
    // Boxed (threads_card_boxes, 2026-12-05): a box with its own Acknowledge takes the card's away.
    // Boxed and listed For your information (group "read", the one rule of 2026-12-08: whatever he
    // must act on has a button): with no box Acknowledge the card keeps its own, whatever its state.
    // Done with nothing unread (2026-12-23): no key at all (nothingToRead, as the web's thread-card-ack.ts).
    expect(card).toMatch(/else if let cardAck \{/);
    expect(card).toMatch(/var cardAck: OrgThreadEntries\.CardAck\? \{ reads\.cardAckDrawn\(boxes, entries: entries\) \}/);
    const reads = readFileSync(join(IOS, 'Views/Org/OrgThreadReads.swift'), 'utf8');
    expect(reads).toMatch(/func cardAck\([^\n]*\{\s*if boxes\?\.byReply == true \{ return owesHim \? nil : \.init\(edit: \.acknowledge, count: 1\) \}\s*return OrgThreadEntries\.cardAck\(entries, owes: owesHim\)\s*\}/);
    expect(reads).toMatch(/func cardAckDrawn\([^\n]*\{\s*guard !closed, !known, !waitsOnHim, boxes\?\.hasAck != true, !nothingToRead,\s*OrgThreadTriage\.showsAcknowledge\(thread\) \|\| \(boxes != nil && thread\.group == \"read\"\) else \{ return nil \}\s*return cardAck\(boxes, entries: entries\)\s*\}/);
    expect(card).toMatch(/if waitsOnHim, canFollowUp, !choices\.isEmpty \{/);
    // The tools on the last line are the family's quiet tool.
    // A Menu drawn small grows its own frame to a finger (walnutMenuTouch, WalnutTouchTarget.swift).
    expect(ask).toMatch(/WalnutMenuLabel\(title: "Snooze"\)\s*\}\s*\.walnutMenuTouch\(\)\s*\.buttonStyle\(\.walnut\(\.tool, size: \.small\)\)/);
    expect(card).toMatch(/private var watchButton[\s\S]{0,400}\.buttonStyle\(\.walnut\(\.tool, size: \.small\)\)/);
  });

  it('the order: options and keys, then the box, then the tools', () => {
    const body = /private var card: some View \{[\s\S]*?\n {8}\}\n/.exec(card)?.[0] ?? '';
    const at = (s: string) => body.indexOf(s);
    expect(at('optionButtons')).toBeGreaterThan(-1);
    // `keys` may wear a modifier on its line (the greyed card hides it: OrgAckStayHidden). With
    // threads_keys_below the card's own key goes to the last row, with the tools.
    const keys = body.search(/\n {12}(?:if !keysBelow \{ )?keys\b/);
    expect(keys).toBeGreaterThan(-1);
    expect(at('optionButtons')).toBeLessThan(keys);
    // Its own field, then its tools, are one part (it stands at the list's bottom while the card is tall).
    expect(keys).toBeLessThan(at('fieldAndKeys'));
    const last = /private var fieldAndKeys: some View \{[\s\S]*?\n {4}\}\n/.exec(card)?.[0] ?? '';
    const field = /private var cardField: some View \{[\s\S]*?\n {4}\}\n/.exec(card)?.[0] ?? '';
    expect(field).toContain('followUpBox');
    expect(last.indexOf('cardField')).toBeGreaterThan(-1);
    expect(last.lastIndexOf('cardField')).toBeLessThan(last.search(/\n {8}(?:(?:let row = )?Group \{ if keysBelow \{ lastRow \} else \{ )?tools\b/));
    // The watch eye is a tool on the last line, never in the header.
    const header = /private var headerButtons: some View \{[\s\S]*?\n {4}\}\n/.exec(card)?.[0] ?? '';
    expect(header).not.toMatch(/org\.thread\.(watch|pin)/);
    expect(card).toMatch(/snoozeMenu\s*\n\s*watchButton/);
    const line = /\} else \{\s*\/\/ Its options or key first[\s\S]*?tools\(item, index: index, count: count\)/.exec(ask)?.[0] ?? '';
    expect(line.indexOf('answer(item)')).toBeGreaterThan(-1);
    expect(line.indexOf('answer(item)')).toBeLessThan(line.indexOf('wordsBox(item)'));
  });
});

describe('the page on show stays till he moves on', () => {
  const row = {}, strip = {}, [a, b, c] = [item('a'), item('b'), item('c')], marks = (task: string) => Object.entries(answeredMarksOf(task)).map(([id, m]) => [id, !!m.over]);
  it('one the task asks no more is marked over, in its place, beside the one that came', () => {
    standOn('t-over', row, a, [a]);
    noteAsksNow('t-over', [b]);
    expect(marks('t-over')).toEqual([['a', true]]);
    const pages = pagesOf([b], answeredMarksOf('t-over'));
    expect(pages.map((p) => p.id)).toEqual(['a', 'b']);
    expect(anyOpen(pages, answeredMarksOf('t-over'))).toBe(true);
    // A list still on the older rows, which hold it, brings it back to nobody.
    noteAsksNow('t-over', [a, b], 'drawn');
    expect(marks('t-over')).toEqual([['a', true]]);
    // Asked again by the server, it is open.
    noteAsksNow('t-over', [a, b]);
    expect(marks('t-over')).toEqual([]);
  });
  it('one that comes beside it, his own answer, and the same question under another id leave no such mark', () => {
    standOn('t-beside', row, b, [b]);
    noteAsksNow('t-beside', [a, b, c]);
    expect(marks('t-beside')).toEqual([]);
    markAskAnswered('t-beside', b, [a, b, c]);
    noteAsksNow('t-beside', [a, c]);
    expect(marks('t-beside')).toEqual([['b', false]]);
    const [by, under] = [{ ...a, id: 'x1', decision: 'q' }, { ...a, id: 'x2', decision: 'q' }];
    standOn('t-same', row, by, [by]);
    noteAsksNow('t-same', [b, under]);
    expect(marks('t-same')).toEqual([]);
  });
  it('with nobody on the card what came is next at once', () => {
    standOn('t-off', row, a, [a], () => false);
    noteAsksNow('t-off', [b]);
    expect(marks('t-off')).toEqual([]);
  });
  it('the mark goes as he leaves', () => {
    standOn('t-left', row, a, [a]);
    noteAsksNow('t-left', [b]);
    standsNoMore('t-left', row);
    expect(marks('t-left')).toEqual([]);
    noteAsksNow('t-left', [c]);
    expect(marks('t-left')).toEqual([]);
  });
  it('two blocks of one task: he is on the card if either says so, and each takes back only its own', () => {
    for (const [one, other] of [[true, false], [false, true]]) {
      const task = `t-two-${one}`;
      standOn(task, row, a, [a], () => one!);
      standOn(task, strip, a, [a], () => other!);
      noteAsksNow(task, [b]);
      expect(marks(task)).toEqual([['a', true]]);
      // The row folded: the strip still shows it.
      standsNoMore(task, row);
      expect(marks(task)).toEqual([['a', true]]);
      standsNoMore(task, strip);
      expect(marks(task)).toEqual([]);
    }
  });
  it('left on one block is not left while he is on the other', () => {
    let on = true;
    standOn('t-move', row, a, [a], () => false);
    standOn('t-move', strip, a, [a], () => on);
    noteAsksNow('t-move', [b]);
    movesOn('t-move', 'a', 5);
    expect(marks('t-move')).toEqual([['a', true]]);
    on = false;
    movesOn('t-move', 'a', 5);
    expect(marks('t-move')).toEqual([]);
  });
  it('the same id with other words or choices is another question under his hand', () => {
    const opts = (...l: string[]) => l.map((label) => ({ id: label, label })) as never;
    const was = { ...a, options: opts('Pine', 'Oak') };
    for (const [n, now] of [{ ...was, options: opts('Oak', 'Neither') }, { ...was, summary: 'Which bark, and how much?' }].entries()) {
      const task = `t-other-${n}`;
      standOn(task, row, was, [was]);
      noteAsksNow(task, [now]);
      const held = Object.values(answeredMarksOf(task));
      expect(held.map((m) => [m.over, m.item.summary, m.item.options])).toEqual([[true, was.summary, was.options]]);
      expect(pagesOf([now], answeredMarksOf(task)).map((p) => p.options)).toEqual([was.options, now.options]);
      // Rows still on the older status bring it back to nobody; asked again as he read it, it is open.
      noteAsksNow(task, [was], 'drawn');
      expect(Object.values(answeredMarksOf(task)).map((m) => m.over)).toEqual([true]);
      noteAsksNow(task, [was]);
      expect(answeredMarksOf(task)).toEqual({});
      // With nobody on it the new one is drawn at once.
      standOn(`${task}-off`, row, was, [was], () => false);
      noteAsksNow(`${task}-off`, [now]);
      expect(answeredMarksOf(`${task}-off`)).toEqual({});
    }
  });
});
