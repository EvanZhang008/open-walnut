/**
 * Every size or sight observer in web/src, and why each is right while a chat row is out of the
 * layout: it asks whether its element's row is out (utils/layer-release-mark.ts insideLayerRelease)
 * before it measures, or it is named here with why a 0 there does no harm.
 *
 * WebKit's layer release (components/sessions/release-offscreen-layers.ts) takes the content of rows
 * off the view out of the layout for a frame or two: the row keeps its height, its children are
 * display: none, and an observer on anything inside it is told 0 wide and 0 tall. 2026-12-20: a code
 * block measured that 0, was marked short and fitting, and its row came back 6 px shorter for a frame
 * (the chat that followed its end stood 18 px from it); four more did the same kind of write (a
 * subagent chip went stacked, a list lost its fade, a stay label went back over the reply field, a
 * pop-up lost its window fit): chat-row-out-measures.test.ts, code-block-fit-hidden.test.ts.
 *
 * What is checked:
 *  - each `new ResizeObserver` and `new IntersectionObserver` in a .ts or .tsx file under web/src, one
 *    kind per observer (`kinds`): a new file, one more or one fewer is red until the list says so;
 *  - an observer listed as asking: the file (or `via`, where its measure lives) calls insideLayerRelease
 *    as many times as it has observers that ask;
 *  - an observer listed as not made today: what makes it (`madeOnlyWith`) is nowhere in web/src;
 *  - a file whose observers measure an element its user places (`users`): every file that imports it,
 *    so a new user (a new card in a row drawing a hook's element or a shared component) is red.
 * What is not checked: the other kinds are a reader's judgment, read in the code when the file or user
 * was listed, not proved here. Not found by the scan: an observer reached through a name other than
 * its constructor, and a read on a row's content made from a frame callback, a scroll or resize
 * listener or a MutationObserver with no size observer behind it (code-block-actions' window resize
 * was one: code-block-fit-hidden.test.ts covers it).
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
const ASKS = /\binsideLayerRelease\(/g;
/** What a file imports from (type-only imports name no use). */
const IMPORTS = /(?:^|\n)\s*(import|export)(\s+type)?\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

type Why =
  /** Watches something that can be inside a chat row, and asks whether the row is out before it measures (in `via` when the measure lives there). */
  | 'asks if its row is out'
  /** Watches something inside a chat row; a 0 there writes nothing, or nothing that stays to the frame the row is back. */
  | 'harmless at 0'
  /** Watches the chat box or its rows themselves: a row out keeps its height, so they read the same. */
  | 'the box or its rows'
  /** Inside a chat, but in a row the release never takes (one with an iframe or a whole thread card, a live row, a layer 0 px tall). */
  | 'never in a row taken out'
  /** Never inside a chat history row: another page, pane, the panel's frame, a portal, the composer. */
  | 'not in a chat row'
  /** Made only under something web/src does not have today (`madeOnlyWith`); judge it again when it comes. */
  | 'not made today';

interface Entry {
  kinds: Why[];
  note: string;
  /** Where the asking observers' measure lives, when not in the file itself. */
  via?: string;
  /** What would make the 'not made today' observer; red once web/src has it. */
  madeOnlyWith?: RegExp;
  /** The files that use it today, when its observers measure an element its user places. */
  users?: string[];
}

/** The file an import names, as the bundler resolves it (`@/` is web/src). */
function resolveImport(from: string, spec: string, files: Set<string>): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = spec.slice(2);
  else if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  else return null;
  for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (files.has(c)) return c;
  return null;
}

/**
 * Every file the scan finds: what each observer it makes is (`kinds`, one per observer, in no order),
 * and, for a file whose observers measure an element its user places (a hook handed a ref, a
 * component drawn where its user draws it), the files that use it today (`users`): a new user is red
 * here until someone judges whether it can draw that element inside a chat history row.
 */
const OBSERVERS: Record<string, Entry> = {
  // Asks.
  'utils/code-block-actions.ts': { kinds: ['asks if its row is out'], note: 'measurable: a code block\'s short and fit marks; its <pre> branch writes nothing at 0' },
  'components/sessions/useStackedTitle.ts': { kinds: ['asks if its row is out'], note: 'a subagent chip\'s title: at 0 it read as no room and went stacked' },
  'hooks/useMoreBelow.ts': { kinds: ['asks if its row is out'], note: 'a capped list\'s fade, in a card\'s palettes: at 0 it read as nothing below' },
  'utils/inline-overlay-fit.ts': { kinds: ['asks if its row is out'], note: 'an open inline pop-up: at 0 it read as closed, its fit undone and no longer watched' },
  'components/org/stay-label.tsx': { kinds: ['asks if its row is out', 'not made today'], via: 'components/org/stay-label-clear.ts', madeOnlyWith: /StayKeysInViewContext(\.Provider|\s+value=)|<StayKeysInViewContext\b/, note: 'the place observer (:270): clearOfFields keeps the label\'s place off the reply field; the press observer (:253) is made only under StayKeysInViewContext, which no Provider gives (madeOnlyWith)', users: ['components/approvals/ThreadApprovals.tsx', 'components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx', 'components/org/RequestCard.tsx', 'components/org/ThreadCompactBox.tsx', 'components/org/ThreadTimeList.tsx', 'components/org/stay-said.tsx', 'components/org/thread-card-answer.tsx', 'components/org/thread-card-boxes.tsx', 'components/org/thread-decision-box.tsx', 'components/org/thread-fold.tsx', 'components/org/thread-reply-entries.tsx', 'components/sessions/chat-thread-card.tsx'] },

  // In a row, harmless at 0.
  'components/sessions/LineRoom.tsx': { kinds: ['harmless at 0'], note: 'the place of the working line at the end of a chat: a 0 is skipped, the place keeps the height it has' },
  'components/sessions/cut-cue.ts': { kinds: ['harmless at 0'], note: 'data-cut comes off at 0 and the size reported when the row is back puts it on in the same callback, before that frame paints', users: ['components/sessions/BashToolCall.tsx', 'components/sessions/MessageCard.tsx', 'components/sessions/SessionMessage.tsx', 'components/sessions/StepRows.tsx'] },
  'components/sessions/LineRoom.tsx': { kinds: ['harmless at 0'], note: 'the line at a chat\'s end: 0 tall is read as no line now, and its place keeps the height it has', users: ['components/sessions/LaneTimeline.tsx', 'components/sessions/SessionWorkingIndicator.tsx'] },
  'components/chat/ChatInput.tsx': { kinds: ['harmless at 0'], note: 'a card\'s reply box: a 0 width asks a grow fit, and textarea-fit writes nothing when nothing overflows', users: ['components/board/BoardReplyDock.tsx', 'components/chat/PluginChatView.tsx', 'components/chat/ReplyComposer.tsx', 'components/dock/FocusDock.tsx', 'components/notes/NotesChat.tsx', 'components/notes/NotesSessionChat.tsx', 'components/sessions/DraftSessionPanel.tsx', 'components/sessions/SessionPanel.tsx', 'components/sessions/SideQuestionDrawer.tsx', 'components/sessions/TreeSplitLeft.tsx', 'components/tasks/AgentSearchFollowUp.tsx', 'components/topics/TopicComposer.tsx'] },
  'components/chat/ComposerRefLayer.tsx': { kinds: ['harmless at 0'], note: 'its place() returns with no offsetParent, which an element under display: none has none of', users: ['components/chat/ChatInput.tsx'] },
  'hooks/useRoomAbove.ts': { kinds: ['harmless at 0'], note: 'the room var falls to its 120 px floor and is written again in the callback of the row\'s return, before paint', users: ['components/chat/ChatInput.tsx'] },
  'hooks/useMenuPlacement.ts': { kinds: ['harmless at 0'], note: 'a trigger with no box starts the anchor-lost grace (600 ms) and is read again; the release lasts a frame or two', users: ['apps/mail/MailCorrectPopover.tsx', 'apps/mail/MailFilterCard.tsx', 'apps/mail/MailGroupCard.tsx', 'components/board/kanban/KanbanCardMenu.tsx', 'components/board/kanban/KanbanChanges.tsx', 'components/board/kanban/KanbanLaneMenu.tsx', 'components/calendar/CalendarContextMenuClassic.tsx', 'components/calendar/CalendarItemPopover.tsx', 'components/calendar/CalendarsPopover.tsx', 'components/calendar/EventCreateForm.tsx', 'components/calendar/MonthView.tsx', 'components/calendar/QuickCreatePopover.tsx', 'components/chat/ChatInput.tsx', 'components/chat/ComposerControlsBar.tsx', 'components/chat/ComposerMoreMenu.tsx', 'components/common/CodeContextMenu.tsx', 'components/common/ContextMenu.tsx', 'components/common/DatePicker.tsx', 'components/common/MicPopover.tsx', 'components/content/CeoComposer.tsx', 'components/hosts/MachinePicker.tsx', 'components/layout/SidebarStatusItems.tsx', 'components/notes/NotesBubbleMenu.tsx', 'components/notes/NotesFormatToolbar.tsx', 'components/org/OrgAlertSnooze.tsx', 'components/org/OrgSettingsMenu.tsx', 'components/org/OrgThreadSnooze.tsx', 'components/org/ThreadFloat.tsx', 'components/org/ThreadOrganizeMenu.tsx', 'components/org/ThreadSweepBar.tsx', 'components/passwords/PasswordsPopover.tsx', 'components/routines/TriggerPill.tsx', 'components/sessions/DraftTaskMenu.tsx', 'components/sessions/EngineSettingsPopover.tsx', 'components/sessions/FileTreeContextMenu.tsx', 'components/sessions/LatestUpdatePopover.tsx', 'components/sessions/ModelPicker.tsx', 'components/sessions/PassageCommentMarks.tsx', 'components/sessions/PermissionModeMenu.tsx', 'components/sessions/ProjectStartFlyout.tsx', 'components/sessions/QuotePinPopover.tsx', 'components/sessions/QuotePinSelectionBar.tsx', 'components/sessions/SessionBrowserChip.tsx', 'components/sessions/SessionControlPills.tsx', 'components/sessions/SessionFileExplorer.tsx', 'components/sessions/SessionHeaderLabels.tsx', 'components/sessions/SessionHeaderMore.tsx', 'components/sessions/SessionPathSelector.tsx', 'components/sessions/SessionServerList.tsx', 'components/sessions/SessionServersChip.tsx', 'components/sessions/SessionTaskbar.tsx', 'components/sessions/TaskQuickActions.tsx', 'components/sessions/ThreadConfirm.tsx', 'components/sessions/ThreadPathBar.tsx', 'components/sessions/ThreadStackCrumbs.tsx', 'components/sessions/ThreadStackFrame.tsx', 'components/sessions/ThreadStackMenu.tsx', 'components/sessions/TriggerPickerPopover.tsx', 'components/settings/PluginProvenanceFlyout.tsx', 'components/settings/PluginUpdateButton.tsx', 'components/settings/sections/MailRuleEditor.tsx', 'components/tasks/AdoptWorkerFlyout.tsx', 'components/tasks/ChangePill.tsx', 'components/tasks/CursorFlyout.tsx', 'components/tasks/FilterChipMenu.tsx', 'components/tasks/FilterMenu.tsx', 'components/tasks/FilterOverflowMenu.tsx', 'components/tasks/LeaderPill.tsx', 'components/tasks/PinShortcutChoices.tsx', 'components/tasks/PluginFieldPicker.tsx', 'components/tasks/PrPill.tsx', 'components/tasks/ProjectHeaderMenus.tsx', 'components/tasks/ReleaseWorkerFlyout.tsx', 'components/tasks/SnoozeChoices.tsx', 'components/tasks/SubtaskPill.tsx', 'components/tasks/TagEditor.tsx', 'components/tasks/TaskBatchMenu.tsx', 'components/tasks/TaskKebabMenu.tsx', 'components/tasks/TaskStatusControl.tsx', 'components/tasks/TaskTagPills.tsx', 'components/tasks/TasksColumnsMenu.tsx', 'components/tasks/TasksPageTable.tsx', 'components/tasks/WaitingChip.tsx', 'components/topics/MentionCard.tsx', 'components/topics/TopicComposer.tsx', 'components/usage/UsageDateRange.tsx', 'components/workspaces/WorkspaceMenuSection.tsx', 'popout/ExtRelay.tsx'] },

  // The box or the rows.
  'components/sessions/reader-anchor.ts': { kinds: ['the box or its rows', 'the box or its rows'], note: 'rows and the box; a delivery of rows all out is skipped; and the box\'s border box', users: ['components/sessions/SessionChatHistory.tsx'] },
  'components/sessions/release-offscreen-layers.ts': { kinds: ['the box or its rows'], note: 'the box\'s width', users: ['components/sessions/SessionChatHistory.tsx', 'components/sessions/late-draw-hold.ts', 'components/sessions/reader-anchor.ts', 'components/sessions/useLineAnchor.ts', 'hooks/useThreadLanding.ts'] },
  'components/sessions/SessionChatHistory.tsx': { kinds: ['the box or its rows', 'the box or its rows'], note: 'the rows while a reply streams (no release then) and the box', users: ['components/dock/FocusDock.tsx', 'components/notes/NotesSessionChat.tsx', 'components/sessions/SessionPanel.tsx', 'components/sessions/SessionReaderPane.tsx', 'components/sessions/SideQuestionDrawer.tsx', 'components/sessions/TreeSplitLeft.tsx', 'components/tasks/AgentSearchFollowUp.tsx'] },
  'components/sessions/useLineAnchor.ts': { kinds: ['the box or its rows', 'the box or its rows'], note: 'the box, its border box and its content box', users: ['components/sessions/SessionChatHistory.tsx'] },
  'components/sessions/PassageCommentMarks.tsx': { kinds: ['the box or its rows'], note: 'the box', users: ['components/sessions/SessionChatHistory.tsx'] },
  'components/sessions/ThreadMap.tsx': { kinds: ['the box or its rows'], note: 'the box', users: ['components/common/FileQuestionRail.tsx', 'components/sessions/SessionChatHistory.tsx'] },
  'components/sessions/ThreadStackFrame.tsx': { kinds: ['the box or its rows', 'the box or its rows'], note: 'the frame around the box, and the box', users: ['components/common/FileThreadLayer.tsx', 'components/sessions/SessionChatHistory.tsx', 'components/sessions/SessionPanel.tsx'] },
  'hooks/useThreadMapLayout.ts': { kinds: ['the box or its rows'], note: 'the box', users: ['components/sessions/SessionChatHistory.tsx'] },
  'hooks/useThreadMarks.ts': { kinds: ['the box or its rows'], note: 'the box, or the file viewer\'s box', users: ['components/common/FileThreadLayer.tsx', 'components/sessions/SessionChatHistory.tsx'] },
  'hooks/useThreadCardPlace.ts': { kinds: ['the box or its rows'], note: 'the box, and the review card in its 0 px layer', users: ['components/sessions/SessionChatHistory.tsx'] },
  'utils/flash-probe.ts': { kinds: ['the box or its rows'], note: 'the box', users: ['components/org/OrgNodeDetail.tsx', 'components/sessions/SessionChatHistory.tsx'] },
  'utils/page-find.ts': { kinds: ['the box or its rows'], note: 'the find root\'s children, for a chat its rows; it redraws on a change of height only', users: ['components/common/PageFind.tsx', 'utils/find-doc.ts', 'utils/selection-echo.ts'] },
  'utils/after-layout.ts': { kinds: ['the box or its rows'], note: '<html> only; of its 5 callers code-block-actions asks first, ChatInput\'s first width read in a card row reads 0 and writes nothing (as its observer), kept-fit, useReadingPlace and scrolled-at-rest (the Threads list) measure outside the rows', users: ['components/chat/ChatInput.tsx', 'components/common/kept-fit.ts', 'components/org/scrolled-at-rest.ts', 'components/sessions/useReadingPlace.ts', 'utils/code-block-actions.ts'] },

  // In a chat, never taken out.
  'components/chat/island-preview.ts': { kinds: ['never in a row taken out'], note: 'inside the preview iframe; a row with an iframe is kept as it is', users: ['components/chat/IslandPreview.tsx', 'components/chat/RichBlocks.tsx'] },
  'components/chat/RichBlocks.tsx': { kinds: ['never in a row taken out'], note: 'a script for the island iframe', users: ['components/chat/ChatMessage.tsx', 'components/chat/SuggestSegments.tsx', 'components/org/thread-card-text.tsx', 'components/sessions/SessionMessage.tsx', 'components/sessions/StreamingBlockView.tsx', 'components/sessions/chat-cards.tsx', 'components/sessions/chat-thread-card.tsx'] },
  'components/common/AnswerBox.tsx': { kinds: ['never in a row taken out'], note: 'prompt cards: live rows (display: contents, no height) and the 0 px card layer', users: ['apps/mail/MailCorrectStepWhere.tsx', 'apps/mail/MailGroupCard.tsx', 'components/common/DocCommentCard.tsx', 'components/common/PermissionAnswerForm.tsx', 'components/content/CeoComposer.tsx', 'components/inbox/ItemConfirmation.tsx', 'components/inbox/LetterView.tsx', 'components/sessions/PassageCommentMarks.tsx', 'components/sessions/PermissionNoteBox.tsx', 'components/sessions/PromptCards.tsx', 'components/sessions/QuotePinSelectionBar.tsx', 'components/sessions/SessionTaskbar.tsx', 'popout/PopoutExtTasks.tsx'] },
  'hooks/useArmAfterAppear.ts': { kinds: ['never in a row taken out'], note: 'prompt cards only, in the phone layout', users: ['components/sessions/PromptCards.tsx'] },
  'components/sessions/ThreadCommentCard.tsx': { kinds: ['never in a row taken out'], note: 'the box; the card is in the 0 px thread card layer', users: ['components/sessions/SessionChatHistory.tsx', 'components/sessions/ThreadReviewSidebar.tsx'] },
  'components/sessions/ThreadReviewSidebar.tsx': { kinds: ['never in a row taken out', 'never in a row taken out'], note: 'the review layer, 0 px tall', users: ['components/sessions/useThreadReviewPane.tsx'] },

  // Not in a chat row.
  'components/actions/top-held-height.ts': { kinds: ['not in a chat row'], note: 'the panel\'s top strip', users: ['components/actions/SessionActionStrip.tsx'] },
  'components/actions/SessionActionStrip.tsx': { kinds: ['not in a chat row', 'not in a chat row', 'not in a chat row'], note: 'the panel\'s top strip', users: ['components/sessions/SessionPanel.tsx'] },
  'components/board/BoardReplyDock.tsx': { kinds: ['not in a chat row'], note: 'board', users: ['components/board/TaskBoardPane.tsx'] },
  'components/board/kanban/KanbanAddTask.tsx': { kinds: ['not in a chat row'], note: 'board', users: ['components/board/kanban/KanbanLane.tsx'] },
  'components/board/kanban/KanbanLaneStrip.tsx': { kinds: ['not in a chat row'], note: 'board', users: ['components/board/kanban/KanbanHeader.tsx'] },
  'components/board/kanban/useKanbanLayout.ts': { kinds: ['not in a chat row'], note: 'board', users: ['components/board/kanban/BoardKanban.tsx'] },
  'components/board/kanban/useScrollEdges.ts': { kinds: ['not in a chat row'], note: 'board', users: ['components/board/kanban/KanbanLanes.tsx'] },
  'components/calendar/CalendarToolbar.tsx': { kinds: ['not in a chat row'], note: 'calendar', users: ['pages/CalendarPage.tsx'] },
  'components/calendar/TimeGrid.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'calendar', users: ['components/calendar/CalendarSidePanel.tsx', 'pages/CalendarPage.tsx'] },
  'components/chat/ClassicDrawingPad.tsx': { kinds: ['not in a chat row'], note: 'a portal', users: ['components/chat/DrawingPad.tsx'] },
  'components/chat/ComposerControlsBar.tsx': { kinds: ['not in a chat row'], note: 'the panel\'s composer', users: ['components/sessions/ComposerModelPill.tsx', 'components/sessions/SessionPanel.tsx'] },
  'components/common/corner-stack.tsx': { kinds: ['not in a chat row'], note: 'toasts', users: ['components/approvals/ApprovalPrompts.tsx', 'components/board/kanban/BoardKanban.tsx', 'components/board/kanban/KanbanToasts.tsx', 'components/common/FileAskNotice.tsx', 'components/common/NotificationToaster.tsx', 'components/hosts/HostConnectCard.tsx', 'components/quickbar/QuickBarReceipts.tsx', 'popout/openPopout.ts'] },
  'components/common/update-notice-float.ts': { kinds: ['not in a chat row'], note: 'the composer of each session panel, which the floating notice stands above; one with no box is left out of its read (bottomAbove)', users: ['components/common/StaleBuildPill.tsx'] },
  'components/common/DocCommentsLayer.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the file viewer', users: ['components/common/FileContentView.tsx'] },
  'components/common/FileContentView.tsx': { kinds: ['not in a chat row'], note: 'the file viewer', users: ['components/chat/FileMentionPopup.tsx', 'components/sessions/SessionDiffView.tsx', 'components/sessions/SessionFileExplorer.tsx', 'popout/PopoutFileView.tsx'] },
  'components/common/FileThreadLayer.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the file viewer', users: ['components/common/FileContentView.tsx', 'components/sessions/SessionDiffView.tsx'] },
  'components/common/NoticeText.tsx': { kinds: ['not in a chat row'], note: 'toasts and the notification feed', users: ['components/board/kanban/KanbanToasts.tsx', 'components/common/NotificationFeedCards.tsx', 'components/common/NotificationToaster.tsx'] },
  'components/common/NotificationPanel.tsx': { kinds: ['not in a chat row'], note: 'sidebar', users: ['components/layout/Sidebar.tsx'] },
  'components/common/PageFind.tsx': { kinds: ['not in a chat row'], note: 'the find scope\'s frame', users: ['App.tsx'] },
  'components/common/PdfPreview.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the file viewer and mail', users: ['apps/mail/MailAttachmentViewer.tsx', 'components/common/FileContentView.tsx'] },
  'components/common/TextFold.tsx': { kinds: ['never in a row taken out'], note: 'its one observer is useHiddenLines, which only thread-reply-card.tsx calls (the top thread, the Threads list, a thread card under a reply, whose row stays); the opening message\'s card, in a chat row, measures through useCutOff', users: ['components/actions/AskCard.tsx', 'components/org/thread-card-text.tsx', 'components/org/thread-reply-card.tsx', 'components/sessions/EngineSettingsPopoverBody.tsx', 'components/sessions/SessionProvenanceCard.tsx'] },
  'components/common/useShiftClickGuard.ts': { kinds: ['not in a chat row'], note: 'notifications', users: ['components/common/NotificationPanel.tsx', 'components/common/NotificationToaster.tsx'] },
  'components/drawing/canvas-overlay.ts': { kinds: ['not in a chat row'], note: 'the drawing pad\'s portal', users: ['components/drawing/DrawingWorkspace.tsx', 'components/drawing/ExcalidrawCanvas.tsx'] },
  'components/drawing/ExcalidrawCanvas.tsx': { kinds: ['not in a chat row'], note: 'the drawing pad\'s portal', users: ['components/drawing/DrawingWorkspace.tsx'] },
  'components/drawing/settled-size.ts': { kinds: ['not in a chat row'], note: 'the drawing pad\'s portal', users: ['components/drawing/ExcalidrawCanvas.tsx'] },
  'components/inbox/useThreadPane.ts': { kinds: ['not in a chat row'], note: 'inbox', users: ['components/inbox/LetterView.tsx'] },
  'components/layout/AppShell.tsx': { kinds: ['not in a chat row'], note: 'app layout', users: ['App.tsx'] },
  'components/layout/PhoneStatusRow.tsx': { kinds: ['not in a chat row'], note: 'phone top bar', users: ['components/layout/PhoneTopBar.tsx'] },
  'components/notes/NotesBubbleMenu.tsx': { kinds: ['not in a chat row'], note: 'notes editor', users: ['components/notes/NotesEditor.tsx'] },
  'components/org/cards-soon.tsx': { kinds: ['not in a chat row'], note: 'the Threads list', users: ['components/org/OrgThreads.tsx', 'components/org/thread-cards-tree.tsx', 'components/org/thread-focus.ts'] },
  'components/org/FeedDots.tsx': { kinds: ['not in a chat row'], note: 'the Threads list', users: ['components/org/OrgThreads.tsx', 'components/org/OrgThreadsByState.tsx', 'components/org/OrgThreadsFlat.tsx', 'components/org/thread-news.tsx'] },
  'components/org/thread-news.tsx': { kinds: ['not in a chat row'], note: 'the Threads list\'s Time view: its scroll box, which new ones he has in view', users: ['components/org/OrgThreads.tsx', 'components/org/ThreadTimeList.tsx'] },
  'components/org/leave-grow.ts': { kinds: ['not in a chat row'], note: 'org leave motion', users: ['components/org/leave-motion.ts'] },
  'components/org/OrgNodeDetail.tsx': { kinds: ['not in a chat row'], note: 'org page', users: ['pages/OrgPage.tsx'] },
  'components/org/land-on-decision.ts': { kinds: ['not in a chat row'], note: 'the floating card (ThreadFloat.tsx), in a portal over the page; thread-focus.ts reads where the decision stands in the Threads list, and observes nothing', users: ['components/org/ThreadFloat.tsx', 'components/org/thread-focus.ts'] },
  'components/org/keys-below.ts': { kinds: ['never in a row taken out'], note: 'the Threads list, and a thread card under a reply, whose row stays; a card out of the layout writes nothing (a 0 is written only as the width of a card that is drawn); thread-fold.tsx, thread-box-reply.tsx, ThreadTimeList.tsx, useAckStay.tsx and useThreadsHold.ts read the switch alone and place no element of it; land-on-decision.ts reads the pinned rows of the floating card alone, which is in a portal', users: ['components/org/CardAckAll.tsx', 'components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx', 'components/org/ThreadCompactBox.tsx', 'components/org/ThreadListBar.tsx', 'components/org/ThreadTimeList.tsx', 'components/org/land-on-decision.ts', 'components/org/thread-box-reply.tsx', 'components/org/thread-card-boxes.tsx', 'components/org/thread-decision-box.tsx', 'components/org/thread-fold.tsx', 'components/org/useAckStay.tsx', 'components/org/useThreadsHold.ts'] },
  'components/org/thread-card-boxes-sight.ts': { kinds: ['never in a row taken out', 'never in a row taken out'], note: 'the Threads list, and a thread card under a reply, whose row stays', users: ['components/org/thread-card-boxes.tsx'] },
  'components/org/ThreadTimeList.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the Threads list\'s Time view: its scroll box, how much more to draw, and whether words he just sent are in view', users: ['components/org/OrgThreads.tsx'] },
  'components/org/thread-focus.ts': { kinds: ['not in a chat row'], note: 'the Threads list\'s root', users: ['components/org/FeedDots.tsx', 'components/org/OrgNodeDetail.tsx', 'components/org/OrgThreads.tsx', 'components/org/OrgThreadsByState.tsx', 'components/org/ThreadListBar.tsx', 'components/org/ThreadOrganizeRun.tsx', 'components/org/ThreadParentLine.tsx', 'components/org/ThreadPeek.tsx', 'components/org/ThreadTimeList.tsx', 'components/org/TopThread.tsx', 'components/org/leave-motion-parts.ts', 'components/org/open-thread.ts', 'components/org/thread-cards-tree.tsx', 'components/org/thread-link-in-list.ts', 'components/org/thread-sweep-frame.tsx', 'components/org/useFeedHold.ts', 'components/org/useThreadSweep.ts', 'components/org/useThreadsHold.ts', 'components/org/useThreadsViewSearch.ts', 'components/sessions/reply-thread-line.tsx'] },
  'components/org/thread-fold.tsx': { kinds: ['never in a row taken out'], note: 'the Threads list, and a thread card under a reply, whose row stays; ThreadTimeList.tsx is the list\'s Time view, and takes only where a card stands in view', users: ['components/org/MergedThreadRow.tsx', 'components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx', 'components/org/ThreadTimeList.tsx', 'components/org/turn-groups.ts'] },
  'components/org/ThreadListBar.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the Threads list', users: ['components/org/OrgThreads.tsx'] },
  'components/org/thread-seen-write.ts': { kinds: ['never in a row taken out'], note: 'the Threads list, and a thread card under a reply, whose row stays', users: ['components/org/thread-box-seen.ts'] },
  'components/org/TopThreadRow.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the top thread, in the panel\'s strip', users: ['components/org/TopThread.tsx'] },
  'components/org/TopThread.tsx': { kinds: ['not in a chat row'], note: 'the top thread', users: ['components/actions/SessionActionStrip.tsx'] },
  'components/org/useThreadCompact.ts': { kinds: ['never in a row taken out'], note: 'the Threads list, and a thread card under a reply, whose row stays', users: ['components/org/OrgThreads.tsx', 'components/org/PoppedThreadCard.tsx', 'components/org/ThreadLayerMenu.tsx', 'components/org/thread-card-boxes.tsx'] },
  'components/org/useThreadSweep.ts': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the Threads list', users: ['components/org/OrgThreads.tsx'] },
  'components/quickbar/QuickBarPanelPage.tsx': { kinds: ['not in a chat row'], note: 'quick bar page', users: ['App.tsx'] },
  'components/sessions/DraftLowerRow.tsx': { kinds: ['not in a chat row'], note: 'a draft panel', users: ['components/sessions/DraftV6Body.tsx'] },
  'components/sessions/DraftV6Body.tsx': { kinds: ['not in a chat row'], note: 'a draft panel', users: ['components/sessions/DraftSessionPanel.tsx'] },
  'components/sessions/DraftWhereMenu.tsx': { kinds: ['not in a chat row'], note: 'a draft panel', users: ['components/sessions/DraftWhereRow.tsx'] },
  'components/sessions/DraftWhereRow.tsx': { kinds: ['not in a chat row'], note: 'a draft panel', users: ['components/sessions/DraftV6Body.tsx'] },
  'components/sessions/GitGlance.tsx': { kinds: ['not in a chat row'], note: 'the diff view', users: ['components/sessions/SessionDiffView.tsx'] },
  'components/sessions/path-selector/useHistoryCap.ts': { kinds: ['not in a chat row'], note: 'the path selector', users: ['components/sessions/SessionPathSelector.tsx'] },
  'components/sessions/SessionBrowserCard.tsx': { kinds: ['not in a chat row'], note: 'the browser chip in the panel header', users: ['components/sessions/SessionBrowserChip.tsx'] },
  'components/sessions/SessionBrowserReplay.tsx': { kinds: ['not in a chat row'], note: 'the browser chip in the panel header', users: ['components/sessions/SessionBrowserCard.tsx'] },
  'components/sessions/SessionDiffView.tsx': { kinds: ['not in a chat row'], note: 'the changes and turns tabs', users: ['components/sessions/SessionChangedTab.tsx', 'components/sessions/SessionTurnsView.tsx'] },
  'components/sessions/SessionFileExplorer.tsx': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the files tab', users: ['components/common/FileViewer.tsx', 'components/sessions/SessionPanel.tsx', 'plugins/views.tsx'] },
  'components/sessions/SessionPanel.tsx': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/chat/AskObjectDrawer.tsx', 'components/chat/AskWalnutSlot.tsx', 'components/org/OrgNodeDetail.tsx', 'components/org/OrgSidePanel.tsx', 'components/sessions/BackgroundTasksPanel.tsx', 'pages/MainPage.tsx', 'pages/NotesPage.tsx', 'plugins/views.tsx', 'popout/PopoutSession.tsx'] },
  'components/sessions/SessionPathSelector.tsx': { kinds: ['not in a chat row'], note: 'the draft launch bar', users: ['components/sessions/DraftLaunchBar.tsx'] },
  'components/sessions/SessionServerList.tsx': { kinds: ['not in a chat row'], note: 'the servers chip and web view', users: ['components/sessions/SessionServersChip.tsx', 'components/sessions/SessionWebView.tsx'] },
  'components/sessions/SessionTerminalPane.tsx': { kinds: ['not in a chat row'], note: 'terminal', users: ['components/sessions/SessionTerminal.tsx'] },
  'components/sessions/SessionTerminal.tsx': { kinds: ['not in a chat row'], note: 'terminal', users: ['components/sessions/SessionPanel.tsx', 'plugins/views.tsx'] },
  'components/sessions/shed-to-fit.ts': { kinds: ['not in a chat row'], note: 'workflow progress, above the box', users: ['components/sessions/WorkflowProgress.tsx'] },
  'components/sessions/SheetWidthEdges.tsx': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/TerminalDock.tsx': { kinds: ['not in a chat row'], note: 'terminal', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/ThreadPanelToast.tsx': { kinds: ['not in a chat row'], note: 'the panel host and its toast', users: ['components/org/thread-card-boxes.tsx', 'components/sessions/SessionChatHistory.tsx', 'components/sessions/SessionPanel.tsx', 'components/sessions/ThreadStackFrame.tsx', 'components/sessions/ThreadTreeRows.tsx'] },
  'components/sessions/ThreadsOnlyView.tsx': { kinds: ['not in a chat row'], note: 'a panel view', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/ThreadTreeDrawer.tsx': { kinds: ['not in a chat row'], note: 'a drawer', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/useReaderSplit.ts': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/useSessionHeaderFit.ts': { kinds: ['not in a chat row'], note: 'the panel header', users: ['components/sessions/SessionHeaderMore.tsx', 'components/sessions/SessionMetaFacts.tsx'] },
  'components/sessions/useTitleRowTight.ts': { kinds: ['not in a chat row'], note: 'the panel title', users: ['components/sessions/SessionPanel.tsx'] },
  'components/sessions/WorkflowGraph.tsx': { kinds: ['not in a chat row'], note: 'workflow progress, above the box', users: ['components/sessions/BackgroundTasksPanel.tsx', 'components/sessions/WorkflowProgress.tsx'] },
  'components/settings/sections/SuggestAccuracyPanel.tsx': { kinds: ['not in a chat row'], note: 'settings', users: ['components/settings/sections/SuggestAccuracySection.tsx'] },
  'components/settings/sections/task-provider-parts.tsx': { kinds: ['not in a chat row'], note: 'settings', users: ['components/settings/sections/TaskProviderRulesGroup.tsx', 'components/settings/sections/TaskProvidersSection.tsx'] },
  'components/settings/settings-pane-context.tsx': { kinds: ['not in a chat row'], note: 'settings', users: ['components/apps-page/AppsHome.tsx', 'components/apps-page/PluginRunsOnGroup.tsx', 'components/apps-page/usePluginStore.ts', 'components/settings/SettingsNav.tsx', 'components/settings/SettingsSection.tsx', 'components/settings/inputs/SectionCard.tsx', 'components/settings/inputs/useCommitField.ts', 'components/settings/inputs/useOptimisticSetting.ts', 'components/settings/sections/AdvancedSection.tsx', 'components/settings/sections/BackupSection.tsx', 'components/settings/sections/BrowserExtensionGroup.tsx', 'components/settings/sections/BrowserSection.tsx', 'components/settings/sections/CalendarMailAccounts.tsx', 'components/settings/sections/CalendarSection.tsx', 'components/settings/sections/CalendarSignInClient.tsx', 'components/settings/sections/CalendarSignInRow.tsx', 'components/settings/sections/FocusTiersSection.tsx', 'components/settings/sections/HistoryRemoteGroup.tsx', 'components/settings/sections/HooksSection.tsx', 'components/settings/sections/JevSettings.tsx', 'components/settings/sections/PermissionsSection.tsx', 'components/settings/sections/PluginConfigCards.tsx', 'components/settings/sections/ProvidersSection.tsx', 'components/settings/sections/ReplicaRemovalGroup.tsx', 'components/settings/sections/SmartTaskCreation.tsx', 'components/settings/sections/TagLinkEditor.tsx', 'components/settings/sections/TagsSection.tsx', 'components/settings/sections/backup/DriveConnect.tsx', 'components/settings/sections/backup/RecoveryKeyGroup.tsx', 'components/settings/sections/backup/RestorePanel.tsx', 'components/settings/sections/cloud/BackupLeaderGroup.tsx', 'components/settings/sections/cloud/BrowserAccessGroup.tsx', 'components/settings/sections/cloud/CompanionKeepGroup.tsx', 'components/settings/sections/cloud/CompanionUpdatesRow.tsx', 'components/settings/sections/cloud/DeviceList.tsx', 'components/settings/sections/cloud/WifiSignIn.tsx', 'components/settings/sections/host-settings-data.tsx', 'pages/AppsPage.tsx', 'pages/ConnectExtensionPage.tsx', 'pages/SettingsPage.tsx', 'test-hooks/page-modules.ts'] },
  'components/tasks/FilterBar.tsx': { kinds: ['not in a chat row'], note: 'tasks panel', users: ['components/tasks/TodoPanel.tsx'] },
  'components/tasks/useRowsStillUnderBar.ts': { kinds: ['not in a chat row'], note: 'tasks panel', users: ['components/tasks/TodoPanel.tsx'] },
  'components/tasks/useTableWindow.ts': { kinds: ['not in a chat row', 'not in a chat row'], note: 'tasks table', users: ['components/tasks/TasksPageTable.tsx'] },
  'components/usage/UsageBreakdownChart.tsx': { kinds: ['not in a chat row'], note: 'usage page', users: ['components/usage/UsageBreakdownCard.tsx'] },
  'hooks/useCutOff.ts': { kinds: ['harmless at 0'], note: 'only through TextFold (NoticeText.tsx has a hook of the same name of its own), in a chat row for the opening message; a box not drawn keeps its last answer (cutOf), so its toggle stays', users: ['components/common/TextFold.tsx'] },
  'hooks/useElementWidth.ts': { kinds: ['not in a chat row'], note: 'draft columns and settings', users: ['components/sessions/DraftWhereColumns.tsx', 'components/settings/sections/HealthMonitorSection.tsx', 'components/settings/sections/RealUseSection.tsx', 'components/settings/sections/VoiceAccuracyTakes.tsx', 'components/settings/sections/VoiceAccuracyTrend.tsx'] },
  'hooks/useHeightVar.ts': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/sessions/SessionPanel.tsx'] },
  'hooks/useHeldInWindow.ts': { kinds: ['not in a chat row'], note: 'the box that scrolls a Threads list', users: ['components/org/useThreadsHold.ts'] },
  'hooks/useHiddenHome.ts': { kinds: ['not in a chat row'], note: 'app', users: ['App.tsx'] },
  'hooks/useMasonryRows.ts': { kinds: ['not in a chat row'], note: 'org chart', users: ['components/org/OrgChartSheet.tsx'] },
  'hooks/usePanelWidthTier.ts': { kinds: ['not in a chat row'], note: 'the panel', users: ['hooks/useThreadStack.ts'] },
  'hooks/useReviewSidebar.ts': { kinds: ['not in a chat row', 'not in a chat row'], note: 'the review pane\'s layout', users: ['components/sessions/useThreadReviewPane.tsx'] },
  'hooks/useScrollAnchor.ts': { kinds: ['not in a chat row'], note: 'the Threads list, todo, mail', users: ['apps/mail/MailAccountsPane.tsx', 'components/org/leave-motion.ts', 'components/org/threads-search-place.ts', 'components/org/useThreadsHold.ts', 'components/tasks/TodoPanel.tsx'] },
  'hooks/useScrollEdges.ts': { kinds: ['not in a chat row'], note: 'org memory panels', users: ['components/org/AgentMemoryPanel.tsx', 'components/org/MemoryFold.tsx'] },
  'hooks/useSheetInHost.ts': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/sessions/SessionPanel.tsx'] },
  'hooks/useSubtitleIndent.ts': { kinds: ['not in a chat row'], note: 'the thread stack header, above the box', users: ['components/sessions/ThreadStackHeader.tsx'] },
  'hooks/useToolbarFit.ts': { kinds: ['not in a chat row'], note: 'header fit and the todo panel', users: ['components/common/HeaderFit.tsx', 'components/tasks/TodoPanel.tsx'] },
  'hooks/useTreeSplit.ts': { kinds: ['not in a chat row'], note: 'the panel', users: ['components/sessions/SessionPanel.tsx'] },
  'pages/MainPage.tsx': { kinds: ['not in a chat row'], note: 'page', users: ['App.tsx'] },
  'plugins/plugin-bounds.ts': { kinds: ['not in a chat row', 'not in a chat row'], note: 'a plugin pane', users: ['plugins/PluginBounds.tsx'] },
  'utils/meta-line-fit.ts': { kinds: ['not in a chat row'], note: 'the todo panel', users: ['components/tasks/TodoPanel.tsx'] },
  'utils/open-at-newest.ts': { kinds: ['not in a chat row'], note: 'org and inbox lists', users: ['components/inbox/useThreadPane.ts', 'components/org/FeedDots.tsx', 'components/org/OrgThreads.tsx', 'components/org/ThreadListBar.tsx', 'components/org/ThreadTimeList.tsx', 'components/org/leave-motion.ts', 'components/org/leave-scroll.ts', 'components/org/shows-new-at-top.ts', 'components/org/thread-cards-tree.tsx', 'components/org/thread-news.tsx', 'components/org/thread-sweep-stuck.ts', 'components/org/useFeedHold.ts', 'components/org/useThreadsHold.ts', 'hooks/scroll-anchor-rows.ts'] },
  'utils/reading-place.ts': { kinds: ['not in a chat row'], note: 'the file viewer', users: ['components/common/FileContentView.tsx', 'components/common/FileThreadLayer.tsx', 'utils/reading-line-dom.ts'] },
  'utils/row-fit.ts': { kinds: ['not in a chat row'], note: 'the todo panel', users: ['components/tasks/TodoPanel.tsx'] },
  'utils/session-open-latency.ts': { kinds: ['not in a chat row'], note: 'the panel; api/sessions.ts only notes a read cut short', users: ['api/sessions.ts', 'components/chat/AskWalnutSlot.tsx', 'components/sessions/SessionChatHistory.tsx', 'components/sessions/SessionPanel.tsx', 'hooks/useSessionHistory.ts', 'pages/MainPage.tsx', 'pages/OrgPage.tsx'] },
  'utils/strip-edges.ts': { kinds: ['not in a chat row'], note: 'tabs and strips, none drawn inside rows (a ChipGroup only as a strip: the filter over the Threads list)', users: ['components/common/NotificationPanel.tsx', 'components/controls/Chip.tsx', 'components/controls/Tabs.tsx', 'components/settings/inputs/SegmentedControl.tsx', 'components/tasks/PinShortcutChoices.tsx'] },
};

describe('size and sight observers while a chat row is out', () => {
  const files = sourceFiles();
  const found = Object.fromEntries(files.map((f) => [f, (read(f).match(MAKES) ?? []).length] as const).filter(([, n]) => n > 0));

  it('every file that makes one has its place in the list, one kind per observer it makes, and the list names no other', () => {
    const listed = Object.fromEntries(Object.entries(OBSERVERS).map(([f, o]) => [f, o.kinds.length]));
    expect(found, 'the observers a file makes changed. A new one: ask insideLayerRelease (utils/layer-release-mark.ts) before it measures anything that can be inside a chat history row (a row the layer release has out reports 0 for all it holds), or give it its kind in OBSERVERS (see Why) with why a 0 there does no harm. One fewer: take its kind out').toEqual(listed);
  });

  it('a file listed as asking asks once for each observer that asks, where it says', () => {
    for (const [file, o] of Object.entries(OBSERVERS)) {
      const asking = o.kinds.filter((k) => k === 'asks if its row is out').length;
      if (!asking) continue;
      const at = o.via ?? file;
      expect((read(at).match(ASKS) ?? []).length, `${at}: insideLayerRelease calls for the ${asking} observer(s) of ${file} that ask`).toBe(asking);
    }
  });

  it('an observer listed as not made today is still not made', () => {
    for (const [file, o] of Object.entries(OBSERVERS)) {
      if (!o.kinds.includes('not made today')) continue;
      expect(o.madeOnlyWith, `${file}: what would make it`).toBeDefined();
      const makers = files.filter((f) => o.madeOnlyWith!.test(read(f)));
      expect(makers, `${file}: an observer listed as not made today can now be made (${o.madeOnlyWith}): judge it as the others and give it its kind`).toEqual([]);
    }
  });

  it('a file whose observers measure what its user places lists every file that uses it', () => {
    const all = new Set(files);
    const usedBy = new Map<string, Set<string>>();
    for (const f of files) {
      for (const m of read(f).matchAll(IMPORTS)) {
        if (m[2]) continue;
        const to = resolveImport(f, m[3] ?? m[4]!, all);
        if (to && to !== f) { if (!usedBy.has(to)) usedBy.set(to, new Set()); usedBy.get(to)!.add(f); }
      }
    }
    for (const [file, o] of Object.entries(OBSERVERS)) {
      if (o.kinds.every((k) => k === 'asks if its row is out')) continue;
      expect(o.users, `${file}: an entry whose observers do not all ask lists its users (an empty list when none uses it)`).toBeDefined();
      const now = [...(usedBy.get(file) ?? [])].sort();
      expect(now, `${file} has a new user, or lost one. Its observers measure an element the user places: if a new user can draw it inside a chat history row (a message, a card, a tool run), that observer must ask insideLayerRelease before it measures (a row the layer release has out reports 0 for all it holds), or the use must show why 0 does no harm; then list the user here`).toEqual([...o.users!].sort());
    }
  });

  it('a row holding a whole thread card is never taken out, as its parts\' entries say', () => {
    expect(read('components/sessions/release-offscreen-layers.ts')).toMatch(/querySelector\('iframe, \.thread-ref-card'\)/);
    const roots = read('components/org/ThreadRefCard.tsx').match(/<div className="[^"]*" data-testid="thread-ref-card"/g) ?? [];
    expect(roots.length).toBeGreaterThan(0);
    expect(roots.filter((r) => !r.startsWith('<div className="thread-ref-card" '))).toEqual([]);
  });
});
