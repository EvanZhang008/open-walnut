/**
 * Every size or sight observer in web/src, and why each is right while a chat row is out of the
 * layout: it asks whether its element's row is out (utils/layer-release-mark.ts insideLayerRelease)
 * before it measures, or it is named here with why a 0 there does no harm.
 *
 * WebKit's layer release (components/sessions/release-offscreen-layers.ts) takes the content of rows
 * off the view out of the layout for a frame or two: the row keeps its height, its children are
 * display: none, and an observer on anything inside it is told 0 wide and 0 tall. 2026-12-20: a code
 * block measured that 0, was marked short and fitting, and its row came back 6 px shorter for a frame
 * (the chat that followed its end stood 18 px from it); three more did the same kind of write (a
 * subagent chip went stacked, a list lost its fade, a stay label went back over the reply field, a
 * pop-up lost its window fit): chat-row-out-measures.test.ts, code-block-fit-hidden.test.ts.
 *
 * What the scan finds: each `new ResizeObserver` and `new IntersectionObserver` in a .ts or .tsx file
 * under web/src, counted per file. A new file, or one more in a listed file, is red here until it is
 * given its place below. What it cannot find: an observer made in one file for an element another file
 * hands it; the place of each is judged by reading which elements it watches.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../web/src');
const read = (f: string) => fs.readFileSync(path.join(WEB, f), 'utf8');

function sourceFiles(dir = WEB, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') sourceFiles(p, out); }
    else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'));
  }
  return out;
}

const MAKES = /new (ResizeObserver|IntersectionObserver)\b/g;
const ASKS = /\binsideLayerRelease\(/;

type Why =
  /** Watches something that can be inside a chat row, and asks whether the row is out before it measures (in `via` when the measure lives there). */
  | 'asks if its row is out'
  /** Watches something inside a chat row; a 0 there writes nothing, or nothing that stays to the frame the row is back. */
  | 'harmless at 0'
  /** Watches the chat box or its rows themselves: a row out keeps its height, so they read the same. */
  | 'the box or its rows'
  /** Inside a chat, but in a row the release never takes (one with an iframe, a live row, a layer 0 px tall). */
  | 'never in a row taken out'
  /** Never inside a chat history row: another page, pane, the panel's frame, a portal, the composer. */
  | 'not in a chat row';

/** Every file the scan finds: how many observers it makes, and why each is right while a row is out. */
const OBSERVERS: Record<string, { n: number; why: Why; note: string; via?: string }> = {
  // Asks.
  'utils/code-block-actions.ts': { n: 1, why: 'asks if its row is out', note: 'measurable: a code block\'s short and fit marks; its <pre> branch writes nothing at 0' },
  'components/sessions/useStackedTitle.ts': { n: 1, why: 'asks if its row is out', note: 'a subagent chip\'s title: at 0 it read as no room and went stacked' },
  'hooks/useMoreBelow.ts': { n: 1, why: 'asks if its row is out', note: 'a capped list\'s fade, in a card\'s palettes: at 0 it read as nothing below' },
  'utils/inline-overlay-fit.ts': { n: 1, why: 'asks if its row is out', note: 'an open inline pop-up: at 0 it read as closed, its fit undone and no longer watched' },
  'components/org/stay-label.tsx': { n: 2, why: 'asks if its row is out', via: 'components/org/stay-label-clear.ts', note: 'clearOfFields keeps the label\'s place off the reply field; its other observer (at his press) needs StayKeysInViewContext, which no Provider gives' },

  // In a row, harmless at 0.
  'components/sessions/cut-cue.ts': { n: 1, why: 'harmless at 0', note: 'data-cut comes off at 0 and the size reported when the row is back puts it on in the same callback, before that frame paints' },
  'components/chat/ChatInput.tsx': { n: 1, why: 'harmless at 0', note: 'a card\'s reply box: a 0 width asks a grow fit, and textarea-fit writes nothing when nothing overflows' },
  'components/chat/ComposerRefLayer.tsx': { n: 1, why: 'harmless at 0', note: 'its place() returns with no offsetParent, which an element under display: none has none of' },
  'hooks/useRoomAbove.ts': { n: 1, why: 'harmless at 0', note: 'the room var falls to its 120 px floor and is written again in the callback of the row\'s return, before paint' },
  'hooks/useMenuPlacement.ts': { n: 1, why: 'harmless at 0', note: 'a trigger with no box starts the anchor-lost grace (600 ms) and is read again; the release lasts a frame or two' },

  // The box or the rows.
  'components/sessions/reader-anchor.ts': { n: 1, why: 'the box or its rows', note: 'rows and the box; a delivery of rows all out is skipped' },
  'components/sessions/release-offscreen-layers.ts': { n: 1, why: 'the box or its rows', note: 'the box\'s width' },
  'components/sessions/SessionChatHistory.tsx': { n: 2, why: 'the box or its rows', note: 'the rows while a reply streams (no release then) and the box' },
  'components/sessions/useLineAnchor.ts': { n: 1, why: 'the box or its rows', note: 'the box' },
  'components/sessions/PassageCommentMarks.tsx': { n: 1, why: 'the box or its rows', note: 'the box' },
  'components/sessions/ThreadMap.tsx': { n: 1, why: 'the box or its rows', note: 'the box' },
  'components/sessions/ThreadStackFrame.tsx': { n: 2, why: 'the box or its rows', note: 'the frame around the box, and the box' },
  'hooks/useThreadMapLayout.ts': { n: 1, why: 'the box or its rows', note: 'the box' },
  'hooks/useThreadMarks.ts': { n: 1, why: 'the box or its rows', note: 'the box, or the file viewer\'s box' },
  'hooks/useThreadCardPlace.ts': { n: 1, why: 'the box or its rows', note: 'the box, and the review card in its 0 px layer' },
  'utils/flash-probe.ts': { n: 1, why: 'the box or its rows', note: 'the box' },
  'utils/page-find.ts': { n: 1, why: 'the box or its rows', note: 'the find root\'s children, for a chat its rows; it redraws on a change of height only' },
  'utils/after-layout.ts': { n: 1, why: 'the box or its rows', note: '<html> only; the one who asks it for a row (code-block-actions) asks first' },

  // In a chat, never taken out.
  'components/chat/island-preview.ts': { n: 1, why: 'never in a row taken out', note: 'inside the preview iframe; a row with an iframe is kept as it is' },
  'components/chat/RichBlocks.tsx': { n: 1, why: 'never in a row taken out', note: 'a script for the island iframe' },
  'components/common/AnswerBox.tsx': { n: 1, why: 'never in a row taken out', note: 'prompt cards: live rows (display: contents, no height) and the 0 px card layer' },
  'hooks/useArmAfterAppear.ts': { n: 1, why: 'never in a row taken out', note: 'prompt cards only, in the phone layout' },
  'components/sessions/ThreadCommentCard.tsx': { n: 1, why: 'never in a row taken out', note: 'the box; the card is in the 0 px thread card layer' },
  'components/sessions/ThreadReviewSidebar.tsx': { n: 2, why: 'never in a row taken out', note: 'the review layer, 0 px tall' },

  // Not in a chat row.
  'components/actions/SessionActionStrip.tsx': { n: 3, why: 'not in a chat row', note: 'the panel\'s top strip' },
  'components/board/BoardReplyDock.tsx': { n: 1, why: 'not in a chat row', note: 'board' },
  'components/board/kanban/KanbanAddTask.tsx': { n: 1, why: 'not in a chat row', note: 'board' },
  'components/board/kanban/KanbanLaneStrip.tsx': { n: 1, why: 'not in a chat row', note: 'board' },
  'components/board/kanban/useKanbanLayout.ts': { n: 1, why: 'not in a chat row', note: 'board' },
  'components/board/kanban/useScrollEdges.ts': { n: 1, why: 'not in a chat row', note: 'board' },
  'components/calendar/CalendarToolbar.tsx': { n: 1, why: 'not in a chat row', note: 'calendar' },
  'components/calendar/TimeGrid.tsx': { n: 2, why: 'not in a chat row', note: 'calendar' },
  'components/chat/ClassicDrawingPad.tsx': { n: 1, why: 'not in a chat row', note: 'a portal' },
  'components/chat/ComposerControlsBar.tsx': { n: 1, why: 'not in a chat row', note: 'the panel\'s composer' },
  'components/common/corner-stack.tsx': { n: 1, why: 'not in a chat row', note: 'toasts' },
  'components/common/DocCommentsLayer.tsx': { n: 2, why: 'not in a chat row', note: 'the file viewer' },
  'components/common/FileContentView.tsx': { n: 1, why: 'not in a chat row', note: 'the file viewer' },
  'components/common/FileThreadLayer.tsx': { n: 2, why: 'not in a chat row', note: 'the file viewer' },
  'components/common/NoticeText.tsx': { n: 1, why: 'not in a chat row', note: 'toasts and the notification feed' },
  'components/common/NotificationPanel.tsx': { n: 1, why: 'not in a chat row', note: 'sidebar' },
  'components/common/PageFind.tsx': { n: 1, why: 'not in a chat row', note: 'the find scope\'s frame' },
  'components/common/PdfPreview.tsx': { n: 2, why: 'not in a chat row', note: 'the file viewer and mail' },
  'components/common/TextFold.tsx': { n: 1, why: 'not in a chat row', note: 'folds only under the top thread\'s CardTextFolds and the Threads list' },
  'components/common/useShiftClickGuard.ts': { n: 1, why: 'not in a chat row', note: 'notifications' },
  'components/drawing/canvas-overlay.ts': { n: 1, why: 'not in a chat row', note: 'the drawing pad\'s portal' },
  'components/drawing/ExcalidrawCanvas.tsx': { n: 1, why: 'not in a chat row', note: 'the drawing pad\'s portal' },
  'components/drawing/settled-size.ts': { n: 1, why: 'not in a chat row', note: 'the drawing pad\'s portal' },
  'components/inbox/useThreadPane.ts': { n: 1, why: 'not in a chat row', note: 'inbox' },
  'components/layout/AppShell.tsx': { n: 1, why: 'not in a chat row', note: 'app layout' },
  'components/layout/PhoneStatusRow.tsx': { n: 1, why: 'not in a chat row', note: 'phone top bar' },
  'components/notes/NotesBubbleMenu.tsx': { n: 1, why: 'not in a chat row', note: 'notes editor' },
  'components/org/cards-soon.tsx': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/FeedDots.tsx': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/leave-grow.ts': { n: 1, why: 'not in a chat row', note: 'org leave motion' },
  'components/org/OrgNodeDetail.tsx': { n: 1, why: 'not in a chat row', note: 'org page' },
  'components/org/thread-card-boxes-sight.ts': { n: 2, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/thread-focus.ts': { n: 1, why: 'not in a chat row', note: 'the Threads list\'s root' },
  'components/org/thread-fold.tsx': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/ThreadListBar.tsx': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/thread-seen-write.ts': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/TopThreadRow.tsx': { n: 2, why: 'not in a chat row', note: 'the top thread, in the panel\'s strip' },
  'components/org/TopThread.tsx': { n: 1, why: 'not in a chat row', note: 'the top thread' },
  'components/org/useBarFit.ts': { n: 1, why: 'not in a chat row', note: 'the Threads list\'s bar' },
  'components/org/useThreadCompact.ts': { n: 1, why: 'not in a chat row', note: 'the Threads list' },
  'components/org/useThreadSweep.ts': { n: 2, why: 'not in a chat row', note: 'the Threads list' },
  'components/quickbar/QuickBarPanelPage.tsx': { n: 1, why: 'not in a chat row', note: 'quick bar page' },
  'components/sessions/DraftLowerRow.tsx': { n: 1, why: 'not in a chat row', note: 'a draft panel' },
  'components/sessions/DraftV6Body.tsx': { n: 1, why: 'not in a chat row', note: 'a draft panel' },
  'components/sessions/DraftWhereMenu.tsx': { n: 1, why: 'not in a chat row', note: 'a draft panel' },
  'components/sessions/DraftWhereRow.tsx': { n: 1, why: 'not in a chat row', note: 'a draft panel' },
  'components/sessions/GitGlance.tsx': { n: 1, why: 'not in a chat row', note: 'the diff view' },
  'components/sessions/path-selector/useHistoryCap.ts': { n: 1, why: 'not in a chat row', note: 'the path selector' },
  'components/sessions/SessionBrowserCard.tsx': { n: 1, why: 'not in a chat row', note: 'the browser chip in the panel header' },
  'components/sessions/SessionBrowserReplay.tsx': { n: 1, why: 'not in a chat row', note: 'the browser chip in the panel header' },
  'components/sessions/SessionDiffView.tsx': { n: 1, why: 'not in a chat row', note: 'the changes and turns tabs' },
  'components/sessions/SessionFileExplorer.tsx': { n: 2, why: 'not in a chat row', note: 'the files tab' },
  'components/sessions/SessionPanel.tsx': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'components/sessions/SessionPathSelector.tsx': { n: 1, why: 'not in a chat row', note: 'the draft launch bar' },
  'components/sessions/SessionServerList.tsx': { n: 1, why: 'not in a chat row', note: 'the servers chip and web view' },
  'components/sessions/SessionTerminalPane.tsx': { n: 1, why: 'not in a chat row', note: 'terminal' },
  'components/sessions/SessionTerminal.tsx': { n: 1, why: 'not in a chat row', note: 'terminal' },
  'components/sessions/shed-to-fit.ts': { n: 1, why: 'not in a chat row', note: 'workflow progress, above the box' },
  'components/sessions/SheetWidthEdges.tsx': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'components/sessions/TerminalDock.tsx': { n: 1, why: 'not in a chat row', note: 'terminal' },
  'components/sessions/ThreadPanelToast.tsx': { n: 1, why: 'not in a chat row', note: 'the panel host and its toast' },
  'components/sessions/ThreadsOnlyView.tsx': { n: 1, why: 'not in a chat row', note: 'a panel view' },
  'components/sessions/ThreadTreeDrawer.tsx': { n: 1, why: 'not in a chat row', note: 'a drawer' },
  'components/sessions/useReaderSplit.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'components/sessions/useSessionHeaderFit.ts': { n: 1, why: 'not in a chat row', note: 'the panel header' },
  'components/sessions/useTitleRowTight.ts': { n: 1, why: 'not in a chat row', note: 'the panel title' },
  'components/sessions/WorkflowGraph.tsx': { n: 1, why: 'not in a chat row', note: 'workflow progress, above the box' },
  'components/settings/sections/SuggestAccuracyPanel.tsx': { n: 1, why: 'not in a chat row', note: 'settings' },
  'components/settings/sections/task-provider-parts.tsx': { n: 1, why: 'not in a chat row', note: 'settings' },
  'components/settings/settings-pane-context.tsx': { n: 1, why: 'not in a chat row', note: 'settings' },
  'components/tasks/FilterBar.tsx': { n: 1, why: 'not in a chat row', note: 'tasks panel' },
  'components/tasks/useRowsStillUnderBar.ts': { n: 1, why: 'not in a chat row', note: 'tasks panel' },
  'components/tasks/useTableWindow.ts': { n: 2, why: 'not in a chat row', note: 'tasks table' },
  'components/usage/UsageBreakdownChart.tsx': { n: 1, why: 'not in a chat row', note: 'usage page' },
  'hooks/useCutOff.ts': { n: 1, why: 'not in a chat row', note: 'only through TextFold; keeps its last answer for a box not drawn anyway' },
  'hooks/useElementWidth.ts': { n: 1, why: 'not in a chat row', note: 'draft columns and settings' },
  'hooks/useHeightVar.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'hooks/useHiddenHome.ts': { n: 1, why: 'not in a chat row', note: 'app' },
  'hooks/useMasonryRows.ts': { n: 1, why: 'not in a chat row', note: 'org chart' },
  'hooks/usePanelWidthTier.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'hooks/useReviewSidebar.ts': { n: 2, why: 'not in a chat row', note: 'the review pane\'s layout' },
  'hooks/useScrollAnchor.ts': { n: 1, why: 'not in a chat row', note: 'the Threads list, todo, mail' },
  'hooks/useScrollEdges.ts': { n: 1, why: 'not in a chat row', note: 'org memory panels' },
  'hooks/useSheetInHost.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'hooks/useSubtitleIndent.ts': { n: 1, why: 'not in a chat row', note: 'the thread stack header, above the box' },
  'hooks/useToolbarFit.ts': { n: 1, why: 'not in a chat row', note: 'header fit and the todo panel' },
  'hooks/useTreeSplit.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'pages/MainPage.tsx': { n: 1, why: 'not in a chat row', note: 'page' },
  'plugins/plugin-bounds.ts': { n: 2, why: 'not in a chat row', note: 'a plugin pane' },
  'utils/meta-line-fit.ts': { n: 1, why: 'not in a chat row', note: 'the todo panel' },
  'utils/open-at-newest.ts': { n: 1, why: 'not in a chat row', note: 'org and inbox lists' },
  'utils/reading-place.ts': { n: 1, why: 'not in a chat row', note: 'the file viewer' },
  'utils/row-fit.ts': { n: 1, why: 'not in a chat row', note: 'the todo panel' },
  'utils/session-open-latency.ts': { n: 1, why: 'not in a chat row', note: 'the panel' },
  'utils/strip-edges.ts': { n: 1, why: 'not in a chat row', note: 'tabs and strips, none drawn inside rows' },
};

describe('size and sight observers while a chat row is out', () => {
  const found = Object.fromEntries(sourceFiles().map((f) => [f, (read(f).match(MAKES) ?? []).length] as const).filter(([, n]) => n > 0));

  it('every file that makes one has its place in the list, with as many as it makes, and the list names no other', () => {
    const listed = Object.fromEntries(Object.entries(OBSERVERS).map(([f, o]) => [f, o.n]));
    expect(found, 'a new size or sight observer: ask insideLayerRelease (utils/layer-release-mark.ts) before it measures something that can be in a chat row, or give it its place in OBSERVERS with why a 0 there does no harm').toEqual(listed);
  });

  it('a file listed as asking does ask, where it says', () => {
    for (const [file, o] of Object.entries(OBSERVERS)) {
      if (o.why !== 'asks if its row is out') continue;
      expect(read(o.via ?? file), `${o.via ?? file} asks insideLayerRelease`).toMatch(ASKS);
    }
  });
});
