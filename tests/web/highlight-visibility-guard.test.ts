/**
 * WebKit paints a Highlight whose words sit under `visibility: hidden` onto the
 * next words it renders (2026-11-03: a Home chat's question marks showed as a
 * green fill and underline on page and plugin titles; utils/highlight-visibility.ts).
 * This file pins the registry filter, and lists every `visibility: hidden` in the
 * app and the plugins this repository ships, each with whether it can hide words a
 * painter marked: one that can must re-check the registry when it turns
 * (useHidesHighlights), so a new hiding surface fails here until it is placed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { keepHighlightRepaints } from '../../web/src/utils/highlight-repaint';
import { refreshHighlightVisibility, visibleHighlight } from '../../web/src/utils/highlight-visibility';

// ── Fakes: an element whose visibility a test turns, a range in it, a setlike Highlight ──
class El {
  nodeType = 1;
  isConnected = true;
  hidden = false;
  parentElement: El | null = null;
  checkVisibility(opts?: { visibilityProperty?: boolean }) { return !(opts?.visibilityProperty && this.hidden); }
}
const rangeIn = (el: El, label: string) => ({ startContainer: el, endContainer: el, label });
type R = ReturnType<typeof rangeIn>;
class FakeHighlight {
  private s: R[];
  priority = 0;
  constructor(...ranges: R[]) { this.s = [...ranges]; }
  get size() { return this.s.length; }
  forEach(cb: (r: R) => void) { this.s.forEach(cb); }
  add(r: R) { this.s.push(r); }
  clear() { this.s = []; }
  labels() { return this.s.map((r) => r.label); }
}
class VisRegistry {
  m = new Map<string, unknown>();
  get(name: string) { return this.m.get(name); }
  set(name: string, value: unknown) { this.m.set(name, value); return this; }
  delete(name: string) { return this.m.delete(name); }
  clear() { this.m.clear(); }
  keys() { return this.m.keys(); }
}
const reg = new VisRegistry();
keepHighlightRepaints(reg);
const held = (name: string) => reg.m.get(name) as FakeHighlight | undefined;

describe('the registry paints no words hidden by visibility', () => {
  afterEach(() => reg.clear());

  it('registers a copy without the hidden ranges, and get answers what the painter set', () => {
    const shown = new El();
    const home = new El();
    home.hidden = true;
    const h = new FakeHighlight(rangeIn(shown, 'page'), rangeIn(home, 'home'));
    h.priority = 4;
    reg.set('thread-mark-neutral', h);
    expect(held('thread-mark-neutral')!.labels()).toEqual(['page']);
    expect(held('thread-mark-neutral')!.priority).toBe(4);
    // Painters compare by identity (page-find, dom-text-search): the painter's own.
    expect(reg.get('thread-mark-neutral')).toBe(h);
    expect(h.labels()).toEqual(['page', 'home']);
    reg.delete('thread-mark-neutral');
    expect(reg.m.has('thread-mark-neutral')).toBe(false);
  });

  it('a surface hidden after the paint is withdrawn on refresh, and painted again when shown', () => {
    const home = new El();
    const h = new FakeHighlight(rangeIn(home, 'asked heading'));
    reg.set('thread-mark-neutral', h);
    expect(held('thread-mark-neutral')).toBe(h);

    home.hidden = true; // Home leaves its route
    refreshHighlightVisibility();
    expect(held('thread-mark-neutral')!.size).toBe(0);
    // The painter's Highlight keeps its ranges for the way back.
    expect(h.labels()).toEqual(['asked heading']);

    home.hidden = false;
    refreshHighlightVisibility();
    expect(held('thread-mark-neutral')!.labels()).toEqual(['asked heading']);
  });

  it('words in hidden Home are left out though their visibility reads visible (it is moved out of the window, utils/home-away.ts)', () => {
    class InHiddenHome extends El { closest(sel: string) { return sel === '.main-page-wrapper-hidden' ? this : null; } }
    const page = new El();
    const h = new FakeHighlight(rangeIn(page, 'page'), rangeIn(new InHiddenHome(), 'home'));
    reg.set('thread-mark-neutral', h);
    expect(held('thread-mark-neutral')!.labels()).toEqual(['page']);
  });

  it('nothing hidden: the painter\'s own Highlight is registered as it is', () => {
    const h = new FakeHighlight(rangeIn(new El(), 'a'));
    expect(visibleHighlight(h)).toBe(h);
    reg.set('walnut-find', h);
    expect(held('walnut-find')).toBe(h);
    refreshHighlightVisibility();
    expect(held('walnut-find')).toBe(h);
  });
});

// ── Every `visibility: hidden` in the app and the shipped plugins ──
const ROOT = path.resolve(__dirname, '../..');
const DIRS = ['web/src', 'examples/plugins', 'plugin-store'];
const sources = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', 'tests'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(css|tsx?|mjs)$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name)) out.push(p);
    }
  };
  for (const d of DIRS) walk(path.join(ROOT, d));
  return out;
};

/** `file :: selector` for a stylesheet rule, `file :: inline (n)` for a component's. */
function hidingSites(): string[] {
  const keys: string[] = [];
  for (const file of sources()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    const css = file.endsWith('.css');
    let src = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    if (!css) src = src.replace(/^\s*(\/\/|\*).*$/gm, '');
    let inline = 0;
    // Not `content-visibility: hidden`: it skips rendering as display: none does, so no mark paints
    // across it; the visibility: hidden on the same wrapper is listed already.
    for (const m of src.matchAll(/(?<![-\w])visibility\s*:\s*['"]?hidden/g)) {
      if (!css) { inline++; continue; }
      const before = src.slice(0, m.index);
      const open = before.lastIndexOf('{');
      const from = Math.max(before.lastIndexOf('}', open), before.lastIndexOf(';', open)) + 1;
      keys.push(`${rel} :: ${before.slice(from, open).trim().replace(/\s+/g, ' ')}`);
    }
    if (inline) keys.push(`${rel} :: inline (${inline})`);
  }
  return keys.sort();
}

/** A surface that hides words a painter marks, and the file that re-checks the registry when it turns. */
const REFRESHES: Record<string, string> = {
  'web/src/styles/fullscreen-tab.css :: html .open-walnut-fullscreen-away:not(.main-page-wrapper *), html .open-walnut-fullscreen-away:not(.main-page-wrapper *) *': 'web/src/hooks/useFullscreen.tsx',
  // The sheet under a sheet: the Files view's full screen turns it here; the threads sheet in SideQuestionDrawer.
  'web/src/styles/fullscreen-tab.css :: html .open-walnut-fullscreen[data-under-sheet][data-under-sheet]': 'web/src/components/common/FileContentView.tsx',
  'web/src/styles/globals.css :: .session-panel-input:has(.side-question-popover.open-walnut-fullscreen)': 'web/src/components/sessions/SideQuestionDrawer.tsx',
  // A question card whose passage scrolled out of the view: its reply and question can carry find's marks.
  'web/src/components/sessions/ThreadCommentCard.tsx :: inline (1)': 'web/src/components/sessions/ThreadCommentCard.tsx',
  // The card field's note slot (FieldNote): its room is kept hidden, words and all, while the card stays; the Threads search can mark them while they show.
  'web/src/components/org/thread-sending.tsx :: inline (1)': 'web/src/components/org/thread-sending.tsx',
  // Where his words go, on a card of a task below, keeps its room under what he sent (FieldLine).
  'web/src/styles/org-threads.css :: .org-thread-field-line[data-said] > .org-thread-goes-to': 'web/src/components/org/thread-card-answer.tsx',
};

const CONTROL = 'a control, pill or count, never words a painter marks';
const PLACING = 'a popover or card hidden only until it is placed: no painter reaches it';
const SLOT = 'an empty slot or measuring box: it holds no painted words';
const HEADER = 'a header or bar: no painter marks its words';
/** Hides nothing a painter marks (thread marks, pins, comments, find), with why. */
const NO_PAINTED_WORDS: Record<string, string> = {
  // A card's artifact labels and their count, until the first answer says which come first (ArtifactHead.tsx).
  'web/src/styles/artifacts.css :: .artifact-head.is-waiting': CONTROL,
  // The slash menu, the [[ list and the # tags of a note: their own rows, before their place is known.
  'web/src/components/notes/useBesideCaret.ts :: inline (1)': CONTROL,
  // The status a greyed card or message had (ConversationStatus.tsx ConversationWord: a dot and a word of Walnut's own), its room kept.
  'web/src/styles/thread-ack-stay.css :: :is(.org-thread[data-ack-stay], [data-ack-stay-box]) .org-conversation-status:not(:where([data-waits] *))': CONTROL,
  // The seat of the small ring of a greyed message's minute, while its status says another word than "Acknowledged": a drawing, no words (stay-ring.tsx RingSeat).
  "web/src/styles/thread-ack-stay.css :: .org-conversation-status:not([data-status='acknowledged']) + .thread-ack-stay-seat": 'a ring, with no words in it',
  // The time of a decision he answered on a narrow card, which gives way to what he chose where the two meet, its room kept.
  'web/src/styles/thread-keys-below.css :: .org-thread.is-keys-below:not([data-ack-gone]) .org-thread-box.is-decision:is([data-ack-stay-box], [data-ack-stay] .is-decision) > .org-thread-entry-meta:has(> .org-thread-box-end > .thread-ack-stay-label:is([data-stay-chose], [data-stay-replied]):not([data-stay-fits])) > .org-thread-entry-by': 'the time of an answer, never words a painter marks',
  'web/src/styles/thread-keys-below.css :: .org-thread.is-keys-below:not([data-ack-gone], .thread-light) .org-thread-box.is-decision:is([data-ack-stay-box], [data-ack-stay] .is-decision) > .org-thread-entry-meta:has(> .org-thread-box-end > .thread-ack-stay-label:not([data-stay-ack])) > .org-conversation-status': CONTROL,
  // The room of a decision's Reply before he answered it: one word of Walnut's own, its room kept.
  'web/src/styles/thread-card-boxes.css :: .org-thread-box-reply-key.is-room': CONTROL,
  // The same on a card in the chat, in the row of its keys.
  'web/src/styles/chat-thread-card.css :: .chat-thread-card-status[aria-hidden="true"]': CONTROL,
  // The seat of a key of the lighter list's bar with nothing left to say, its room kept (ThreadLightBar.tsx).
  'web/src/styles/thread-light-bar.css :: .thread-light-key[data-seat], .thread-light-clear[data-seat]': CONTROL,
  'web/src/styles/thread-requests.css :: .org-request-all[data-seat]': CONTROL,
  "web/src/styles/thread-light-bar.css :: :where([data-gives~='stack']) .thread-light-new[data-on] ~ .thread-light-where": 'the line that says where he is, a name of the bar and no words of a card, while New stands in its seat',
  'web/src/styles/thread-light-bar.css :: .thread-light-where': 'the seat of the line that says where he is, empty while hidden',
  'web/src/styles/thread-light-card.css :: .org-request-seat[aria-hidden]': 'the empty room of an Acknowledge, no words in it',
  // The status in the head of a card greyed whole, the same.
  // A card greyed in place after his Acknowledge (threads_ack_stays): its own controls, hidden with their room kept.
  'web/src/styles/thread-ack-stay.css :: .org-thread[data-ack-stay] :is(.org-thread-actions, .ask-card-answer, .org-thread-box-end, .org-thread-follow, .org-thread-close, .ask-card-close)': CONTROL,
  // The reply places of a card another's write took (gone-stay.ts): Reply, the mic and send, off.
  'web/src/styles/thread-ack-stay.css :: .org-thread[data-ack-gone] .org-thread-box-reply-key': CONTROL,
  // A box greyed in place in its card (threads_ack_stays): its own Acknowledge and menu, under its "Acknowledged".
  'web/src/styles/thread-ack-stay.css :: [data-ack-stay-box] :is(.org-thread-entry-ack, .org-thread-box-menu, .org-thread-box-choices)': CONTROL,
  // The seat of a chat card's quiet-line Acknowledge: a hidden copy of the stay's label and Undo, kept only for its width (chat-thread-card-foot.tsx SeatRoom).
  'web/src/styles/chat-thread-card.css :: .chat-thread-card-seat-room': CONTROL,
  // The room of "Needs you" under "Acknowledged" on the lighter card.
  // "Acknowledged" on a narrow card, open: its key says "Collapse" in that room.
  // The dot of "Needs you" once he answered that decision: no words, its room kept behind "Replied".
  'web/src/styles/thread-light-decision.css :: .thread-light.thread-light.thread-light .org-thread-box.is-decision > .org-thread-entry-meta > .org-conversation-status > .wn-notice-status[data-tone=\'muted\'] > .wn-dot': CONTROL,
  'web/src/styles/thread-light-foot.css :: .light-foot-again[data-unseen]': CONTROL,
  'web/src/styles/thread-light-foot.css :: [data-news-in-bar] .light-news[data-shown]': CONTROL,
  'web/src/styles/thread-light-foot.css :: .light-foot-next[data-stays]': CONTROL,
  // "updated 5h ago" while the label of his press stands over it: the time alone, no words of the thread.
  // The foot of a chat card as it stood before his Acknowledge, kept under the keys drawn since (chat-thread-card-foot.tsx FootRoom).
  'web/src/styles/chat-thread-card.css :: .chat-thread-card-foot-room': CONTROL,
  // A decision held greyed by his reply (stay-said.tsx HeldField): the field under his words, its room kept; his words are drawn over it.
  'web/src/styles/thread-stay-field.css :: .thread-stay-under': 'a field kept under the words drawn over it: no painter marks a field',
  'web/src/styles/thread-stay-field.css :: .org-thread-box-reply[data-ready][data-stays]': 'the empty field of the Reply on a decision, ready for his next words, out of sight with his focus in it: no painter marks a field',
  'web/src/styles/thread-stay-field.css :: .org-thread-box-reply[data-stays] > .org-thread-box-field': 'the empty field he sent from, out of sight with his focus in it: no painter marks a field',
  // An approval he answered greyed alone in its card (ThreadApprovals.tsx HeldApproval): its Approve and Deny, hidden with their room kept
  // under its label (its "Approve, and stop asking me" stays in sight, off: QA 1215e item 4).
  'web/src/components/approvals/approvals.css :: .approval-thread-box[data-ack-stay-box] .approval-actions > button': CONTROL,
  // The same keys of an approval drawn as at his press on a card greyed whole by his answer (review L-d).
  'web/src/components/approvals/approvals.css :: [data-ack-stay] .approval-thread-box[data-approval-held] :is(.approval-actions > button, .approval-stop-asking)': CONTROL,
  // The "Approve?" mark and the frozen time left of an approval he answered: a status word and a clock, no words he searches.
  'web/src/components/approvals/approvals.css :: .approval-thread-box[data-approval-held] .approval-head :is(.approval-kicker, .approval-clock)': CONTROL,
  // A card greyed by his choice: its group's old state word, generated content that only sizes the box his choice's word takes (ThreadState.tsx).
  'web/src/styles/thread-ack-stay.css :: .org-thread-state-stay::before': 'generated content that only sizes a box: no words in the page a painter marks',
  // A chat card he chose on: the line that had asked him, generated content that only sizes its empty room (ConversationStatus.tsx LineRoom).
  'web/src/styles/org-threads.css :: .org-thread-tldr.is-empty[data-room]::before': 'generated content that only sizes a box: no words in the page a painter marks',
  // The sweep's key hint on the card it holds (thread-sweep-frame.tsx SweepKeys), its room the card's own until the sweep jumps on, seen only with the focus.
  'web/src/styles/thread-sweep.css :: :is(.org-thread, .thread-time-item)[data-sweep-room=\'ack\'] .thread-sweep-keys[data-keys=\'ack\'], :is(.org-thread, .thread-time-item)[data-sweep-room=\'pick\'] .thread-sweep-keys[data-keys=\'pick\']': CONTROL,
  // The number beside each option of that card: generated content in a key's own badge.
  'web/src/styles/thread-sweep.css :: :is(.org-thread, .thread-time-item)[data-sweep-room] .org-answer-options .org-answer-option-n': CONTROL,
  'web/src/styles/one-card-view.css :: @media not all and (pointer: coarse) { .one-card .org-answer-options .org-answer-option-n.org-answer-option-n': CONTROL,
  // The letter of a key beside the microphone, drawn by the sheet.
  "web/src/styles/one-card-view.css :: .one-card [data-cap='v'][data-cap-beside]::after": CONTROL,
  // "Chose ..." gives way to the notice that this answer was not delivered: a state's label, no words of a message.
  'web/src/styles/top-thread-row.css :: [data-undelivered] .thread-ack-stay-label': CONTROL,
  // The same greyed card's actions rows: the stuck row itself stays painted (it lies over the card's words), the keys and field a row holds are hidden.
  'web/src/styles/org-threads.css :: .org-thread[data-ack-stay] :is(.org-thread-actions, .ask-card-answer) > :not(.thread-ack-stay-label)': CONTROL,
  // A control the answer being written brings keeps its room hidden until the store has it (threads_card_stream, LiveRoom),
  // and the head's latest line keeps an empty room while the card's answer is on its way (LiveLatestRoom): no words in either.
  // A message's status word that went with his press (ConversationWordKept): a dot and a word of Walnut's own, its room kept.
  'web/src/components/org/ConversationStatus.tsx :: inline (1)': CONTROL,
  'web/src/components/org/card-live-words.tsx :: inline (2)': CONTROL,
  // The room of a box's menu key before its replies have ids (thread-card-box-menu.tsx): an icon key, no words.
  'web/src/components/org/thread-card-box-menu.tsx :: inline (1)': CONTROL,
  // The room of "1 to decide" in the lighter head once he answered it: a key, no words of the thread.
  // The session history's hidden 2049 px line that keeps its WebKit layer tiled (utils/webkit-layer-tiling.ts): empty content, no words.
  'web/src/styles/globals.css :: .session-history[data-keep-tiled]::after': 'an empty 1 px line that only widens the layer: no words a painter marks',
  // The Settings pane's hidden 2049 px line, the same device (settings-nav.css).
  'web/src/styles/settings-nav.css :: .settings-container .settings-pane.settings-content[data-keep-tiled]::before': 'an empty 1 px line that only widens the layer: no words a painter marks',
  // A search result's "·" before the word that starts a wrapped line: a separator, never words.
  'web/src/styles/badge.css :: .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row > [data-line-start][data-line-start]::before': 'the "·" separator of a wrapped search line: no words a painter marks',
  // A status card's "·" before the word that starts its wrapped meta line (meta-line-fit.ts).
  'web/src/styles/status-sections.css :: .status-card-meta > [data-line-start][data-line-start]::before': 'the "·" separator of a wrapped status card meta line: no words a painter marks',
  // The off-screen probes that measure a scrollbar track and a kept gutter (Settings' pane).
  'web/src/utils/scrollbar-metrics.ts :: inline (2)': SLOT,
  // The v6 draft's Fix Walnut key and its folder words, kept as a hidden slot in Quick chat: a control, no marked words.
  'web/src/styles/draft-v6-fix-walnut.css :: .draft-v6-fix[inert]': SLOT,
  // A shortcut row's Reset key while the row listens for new keys: its room is kept so Change stays put (keyboard/ShortcutChangeControl.tsx).
  'web/src/styles/keyboard-shortcuts.css :: .shortcuts-settings-control > .shortcuts-settings-held': 'a key kept as a hidden slot: a control, no words a painter marks',
  // The empty probe that reads the rail's width closed and open before the page slides.
  'web/src/components/layout/rail-width.ts :: inline (1)': 'an empty probe that measures the rail, removed in the same task: no words a painter marks',
  // A topic line's time in the avatar column, shown on hover: a clock, no words a painter marks.
  'web/src/styles/topics.css :: .topic-msg-clock': CONTROL,
  // The calendar grid's hour label next to the now line, hidden so the two times do not overlap.
  'web/src/components/calendar/TimeGrid.tsx :: inline (1)': HEADER,
  // The arrow slot of a notes tree row with nothing under it, kept so names line up.
  'web/src/styles/globals.css :: .notes-tree-arrow.notes-tree-arrow-empty': SLOT,
  // A column's jump number (JumpBadge), hidden for the frame it measures where its header ends.
  'web/src/pages/MainPage.tsx :: inline (1)': PLACING,
  // A calendar day grid's hour label ("9 AM"), hidden where the now line's own time label sits.
  'web/src/components/calendar/TimeGrid.tsx :: inline (1)': HEADER,
  'web/src/styles/plugin-updates.css :: .plugin-update-label::after': SLOT,
  'web/src/styles/plugin-updates.css :: .plugin-update-slot': SLOT,
  'web/src/styles/board-kanban-controls.css :: .kanban-lane-strip-measure': SLOT,
  'web/src/styles/session-servers.css :: .session-servers-strip-chips.session-servers-measure': SLOT,
  'web/src/styles/thread-watch-bar.css :: .thread-watch-ruler': SLOT,
  // The strip Stop's other label ("Stop :port" or "Stopping…"), kept to hold the button's width.
  'web/src/styles/session-servers.css :: .session-servers-strip-stop-off': CONTROL,
  'web/src/styles/tasks-page.css :: .tp-group-kebab-wrap': CONTROL,
  // A tree line's take-out arrow, shown on the line's hover (WorkerFoldTree.tsx).
  'web/src/styles/worker-fold.css :: .worker-fold-action': CONTROL,
  // The row's put-back arrow, laid out but hidden until the row's hover so showing it never reflows the title.
  'web/src/styles/worker-fold.css :: @media (hover: hover) and (min-width: 769px) and (min-height: 501px), (hover: hover) and (min-width: 769px) and (pointer: fine) { .status-section-card .worker-fold-row-back': CONTROL,
  'web/src/styles/human-inbox-items.css :: .hii-inert-slot': SLOT,
  // The split inbox's row buttons, shown on the row's hover; hidden, they still hold their width.
  'web/src/styles/inbox-split.css :: .hib-index-row .hib-row-actions': CONTROL,
  'web/src/styles/inbox-split.css :: .hib-inbox-pane[data-density="compact"] .hib-row-actions': CONTROL,
  // The empty, inert copy that holds a widened row's place in the list (truncation-peek-row.ts).
  'web/src/styles/truncation-peek.css :: [data-peek-placeholder]': SLOT,
  'web/src/styles/launch-source.css :: .launch-source-tag.is-placeholder': SLOT,
  "web/src/styles/composer-controls.css :: .composer-control[data-add-menu='true'] > .mode-toggle-pill, .composer-control[data-add-menu='true'] > .session-notes-pill, .composer-control[data-add-menu='true'] > .side-question-root > .side-question-pill": CONTROL,
  'web/src/styles/board-kanban.css :: .board-kanban .kanban-card-actions': CONTROL,
  'web/src/styles/board-kanban.css :: .board-kanban .kanban-card:hover .kanban-card-foot-right, .board-kanban .kanban-card:focus-within .kanban-card-foot-right': CONTROL,
  'web/src/styles/board-kanban.css :: .board-kanban .kanban-lanes.is-dragging .kanban-card .kanban-card-actions': CONTROL,
  'web/src/styles/doc-comments.css :: .doc-comment-slot': PLACING,
  'web/src/styles/filter-bar.css :: .fb-only': CONTROL,
  'web/src/styles/filter-bar.css :: .fb-opt:hover .fb-opt-body .tp-count, .fb-opt:focus-within .fb-opt-body .tp-count, .fb-opt:has(.fb-only):hover .fb-opt-default, .fb-opt:has(.fb-only):focus-within .fb-opt-default': CONTROL,
  'web/src/styles/filter-bar.css :: .fb-opt-body .tp-count, .fb-opt:has(.fb-only) .fb-opt-default': CONTROL,
  'web/src/styles/phone-fixes-r4.css :: .app-shell-navigation .session-history .phone-prompt-pill.is-seen': CONTROL,
  'web/src/styles/phone-session.css :: .app-shell-navigation .session-panel.is-phone-layer > .session-panel-header': HEADER,
  'web/src/styles/session-header-fit.css :: .session-meta-row-2 [data-header-spacer="true"]': SLOT,
  'web/src/styles/phone-layout.css :: .app-shell-navigation .phone-topbar-sync': CONTROL,
  'web/src/styles/settings-shell.css :: .settings-pane-stickybar-inner': HEADER,
  'web/src/styles/phone-settings.css :: @media (max-width: 768px), (pointer: coarse) and (max-height: 500px) { .app-shell-navigation .settings-layout[data-phone-settings] .settings-pane-stickybar-title': HEADER,
  'web/src/styles/remote-hosts.css :: .rh-row-more-space': SLOT,
  'web/src/styles/thread-review.css :: .thread-review-card[data-enlarged="true"]': 'a review card under its open full card: its words are a summary, never a marked passage',
  'web/src/styles/attention-banner.css :: .hpb-below-slot': SLOT,
  'web/src/styles/host-status.css :: .hpb-btn-stack::before': SLOT,
  'web/src/styles/host-status.css :: .hpb-btn-stack::after': SLOT,
  'web/src/styles/phone-settings.css :: .app-shell-navigation .settings-layout[data-phone-settings="list"] > .settings-pane': 'a settings pane on the phone: no painter marks settings',
  'web/src/styles/phone-settings.css :: .app-shell-navigation .settings-layout[data-phone-settings="pane"] > .settings-nav': 'the settings list on the phone: no painter marks it',
  'web/src/styles/globals.css :: .tier-project-label-inert .tier-project-label-actions': CONTROL,
  'web/src/styles/globals.css :: .tier-separator-inert .tier-separator-delete': CONTROL,
  'web/src/styles/globals.css :: .tier-separator-inert .tier-separator-edit': CONTROL,
  'web/src/styles/globals.css :: @media (max-width: 768px), (pointer: coarse) and (max-height: 500px) { .sidebar': 'the sidebar on a narrow screen: no painter marks it',
  'web/src/styles/globals.css :: .session-panel.has-host-header > .session-panel-header': HEADER,
  'web/src/styles/thread-map.css :: .thread-map-item:hover .thread-map-status, .thread-map-item:focus-within .thread-map-status': CONTROL,
  'web/src/styles/buttons.css :: .btn-reserve::before': SLOT,
  'web/src/styles/buttons.css :: .btn-reserve::after': SLOT,
  // The "·" before a search row's word that starts a wrapped line: generated content, no words a painter marks.
  'web/src/styles/badge.css :: .todo-search-results .todo-item-content[data-search-meta] > .todo-item-title-row > [data-line-start][data-line-start]::before': SLOT,
  'web/src/styles/corner-stack.css :: .corner-stack.is-tucked, .corner-stack.under-drawer': 'the notice corner (toasts, the approval card): a portal of its own that no painter searches or marks',
  'web/src/components/approvals/approvals.css :: .corner-stack.approval-dialog-open': 'the notice corner (toasts, the approval card): a portal of its own that no painter searches or marks',
  'web/src/styles/git-glance.css :: .session-diff-refreshing.is-idle': CONTROL,
  'web/src/styles/session-plain-chat.css :: .session-panel.is-plain-chat:not(.draft-session-panel) > .session-panel-header': HEADER,
  'web/src/styles/walnut-agent.css :: .draft-header-tool-spacer': SLOT,
  // Reserves the width of the other label (Show/Hide, Copy/Copied) so the button never resizes (8c4167e3b).
  'web/src/styles/corner-stack.css :: :is(.notice-details-words, .notice-cmd-copy-words)::after': SLOT,
  'web/src/components/tasks/LinkHoverCard.tsx :: inline (1)': PLACING,
  'web/src/popout/ExtRelay.tsx :: inline (1)': PLACING,
  'web/src/components/passwords/PasswordsPopover.tsx :: inline (1)': PLACING,
  'web/src/components/content/CeoComposer.tsx :: inline (1)': PLACING,
  'web/src/components/common/SelectionAskPill.tsx :: inline (1)': PLACING,
  'web/src/components/sessions/ThreadStackFrame.tsx :: inline (1)': PLACING,
  'web/src/components/sessions/ThreadConfirm.tsx :: inline (1)': PLACING,
  'web/src/components/sessions/SessionCodeView.tsx :: inline (1)': 'the code editor frame while it starts: a frame of its own, nothing painted yet',
  'web/src/pages/PluginAppPage.tsx :: inline (1)': 'a plugin page while it loads: nothing painted yet',
};

describe('every visibility: hidden is placed', () => {
  const sites = hidingSites();
  it('lists each one: a surface that re-checks the registry, or one with no painted words', () => {
    const listed = [...Object.keys(REFRESHES), ...Object.keys(NO_PAINTED_WORDS)].sort();
    expect(sites, 'a new visibility: hidden: if it can hide marked words, call useHidesHighlights where it turns and list it in REFRESHES; else say why in NO_PAINTED_WORDS').toEqual(listed);
  });
  it('a surface in REFRESHES re-checks the registry when it turns', () => {
    for (const [site, file] of Object.entries(REFRESHES)) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), `${site} turns in ${file}`).toMatch(/useHidesHighlights\(/);
    }
  });
});
