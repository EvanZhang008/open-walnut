/**
 * Every main scrolling box of the app beside the kind its scrolls are recorded under
 * (web/src/utils/scroll-latency.ts). `cls` is the element that scrolls, which is often not the list
 * it is known by: Home's list scrolls in the box around it. scroll-latency.test.ts holds the table
 * to the style sheets both ways, so a box renamed, or a new one in these parts of the app, is red
 * until it is sorted here.
 */
import type { ScrollBox } from '../../src/core/usage-watch/client-budgets'

export interface Row {
  place: string
  /** The class of the element that scrolls. */
  cls: string
  kind: ScrollBox
  /** Its other classes that matter, and the classes of what is around it, outermost first. */
  also?: string
  around?: string[]
  /** Its class is put together from parts in the code, so only the style sheets name it whole. */
  builtName?: true
}

export const SCROLL_BOX_TABLE: readonly Row[] = [
  // Home
  { place: 'Home task list, All and Pinned views, and Flat', cls: 'home-navigation-scroll', kind: 'tasks' },
  { place: 'Home task list, Projects and search', cls: 'todo-panel-list', kind: 'tasks', around: ['home-navigation-scroll'] },
  { place: 'Home task list, one tier', cls: 'todo-pinned-wrapper', kind: 'tasks', around: ['home-navigation-scroll'] },
  { place: 'Home task list, the rows of one tier', cls: 'todo-pinned-list-scroll', kind: 'tasks', around: ['home-navigation-scroll', 'todo-pinned-wrapper'] },
  { place: "Home's Board, a column", cls: 'home-board-column-body', kind: 'tasks' },
  { place: 'A Board, a lane', cls: 'kanban-lane', kind: 'tasks', around: ['board-kanban'] },
  { place: 'A Board, narrow', cls: 'kanban-lanes-narrow', kind: 'tasks', builtName: true, around: ['board-kanban'] },
  // The Tasks page
  { place: 'The Tasks page, the list', cls: 'tp-table-scroll', kind: 'tasks' },
  { place: 'The Tasks page, its projects and filters', cls: 'tp-rail-scroll', kind: 'tasks' },
  { place: 'The Tasks page, the columns menu', cls: 'tp-cols-popover', kind: 'other' },
  { place: 'The Tasks page, the priority menu', cls: 'tp-pri-popover', kind: 'other' },
  { place: 'The Tasks page, the project menu', cls: 'tp-proj-popover', kind: 'other' },
  { place: "The browser extension's panel, its tasks", cls: 'ext-tasks-lists', kind: 'tasks' },
  // Threads: List, Tree and Time draw in the same box
  { place: 'Threads beside a chat (List, Tree, Time)', cls: 'session-threads-body', kind: 'threads' },
  { place: 'Threads in place of a chat', cls: 'threads-only-view', kind: 'threads' },
  { place: 'Threads, what a search found', cls: 'threads-search-layer', kind: 'threads' },
  { place: "Org's side bar, Threads", cls: 'org-rail-body', also: 'org-rail-threads', kind: 'threads' },
  { place: 'A thread card floating beside its row or link', cls: 'top-row-float', kind: 'threads' },
  // The card that comes up over a chat: its parts scroll, the list around them does not
  { place: 'The card over a chat, its boxes', cls: 'org-thread-boxes-ground', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: "The card over a chat, a decision's words", cls: 'org-thread-decision-words', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its description', cls: 'org-thread-desc', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its entries', cls: 'org-thread-entries', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its summary', cls: 'org-thread-summary', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its unread words', cls: 'org-thread-unread', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its conversation', cls: 'org-thread-conversation', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, its question', cls: 'org-thread-decision-question', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, a name of two lines', cls: 'org-thread-title', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'The card over a chat, the whole of it in the lowest window', cls: 'org-thread', kind: 'threads', around: ['session-top', 'top-thread-list'] },
  { place: 'A thread card, what was sent', cls: 'org-thread-box-sent', kind: 'threads', around: ['session-threads-body'] },
  { place: 'A thread card, a folded text with more than words in it', cls: 'org-thread-fold', kind: 'threads', around: ['session-threads-body'] },
  // Chats
  { place: "A chat's history, in every panel and drawer", cls: 'session-history', kind: 'chat' },
  { place: 'The chat of a plugin and of the notes', cls: 'chat-panel', kind: 'chat' },
  { place: 'A thread shown inside a chat', cls: 'org-thread-list', kind: 'chat', around: ['session-history'] },
  { place: "A comment's card beside a chat", cls: 'thread-card-body', kind: 'chat' },
  { place: "A topic's chat", cls: 'topic-messages', kind: 'chat' },
  { place: "A topic's side panel", cls: 'topic-side', kind: 'other' },
  { place: 'A topic, a dialog', cls: 'topic-dialog', kind: 'other' },
  { place: 'A topic, who may join', cls: 'topic-candidates', kind: 'other' },
  { place: 'A topic, the @ menu', cls: 'topic-mention-menu', kind: 'other' },
  { place: "A topic, a member's card", cls: 'topic-mention-card', kind: 'other' },
  // Notes
  { place: 'Notes, the editor', cls: 'notes-editor-content', kind: 'notes', around: ['notes-editor-pane'] },
  { place: 'A note in a window of its own, and the memory files', cls: 'notes-editor-content', kind: 'notes' },
  { place: 'Notes, the pane around the editor', cls: 'notes-editor-pane', kind: 'notes' },
  { place: 'Notes, the list', cls: 'notes-tree-body', kind: 'notes', around: ['notes-tree-pane'] },
  { place: 'Notes, the list on a phone', cls: 'notes-tree-pane', kind: 'notes' },
  { place: 'The scratchpad', cls: 'global-notes-body', kind: 'notes' },
  { place: 'The scratchpad, popped out', cls: 'notes-popup-body', kind: 'notes' },
  // Org
  { place: "Org's side bar, Tasks", cls: 'org-rail-body', also: 'org-task-sections', kind: 'tasks' },
  { place: "Org's side bar, Brief", cls: 'org-rail-body', kind: 'other' },
  { place: "Org's list of agents", cls: 'org-list-scroll', kind: 'other' },
  { place: "Org, a node's team", cls: 'org-detail-body-team', kind: 'other', builtName: true },
  { place: "A chat's drawer of its questions", cls: 'thread-drawer-scroll', kind: 'other' },
  // Settings
  { place: 'Settings, the page', cls: 'settings-content', kind: 'other' },
  { place: 'Settings, its list of sections', cls: 'settings-nav-list', kind: 'other' },
  { place: 'Settings, a dialog', cls: 'settings-detail-dialog-body', kind: 'other' },
  { place: 'Settings, a block of text', cls: 'settings-mono-block', kind: 'other' },
]
