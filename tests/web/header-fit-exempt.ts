/**
 * Header rows that stay off the shared header rule (components/common/HeaderFit.tsx), each with
 * why it can never let its buttons crush its title at any width. Keyed `<file under web/src>
 * <class the scan names the row by>` (header-fit-scan.ts rowKey). header-fit-ratchet.test.ts
 * fails on an entry whose row is gone or now on the rule, and on one with no real reason.
 */
export const HEADER_FIT_EXEMPT: Record<string, string> = {
  // Rows whose buttons sit on another line than the title, by design.
  'apps/mail/MailGroupedHeader.tsx mail-list-head': 'The mail list head wraps on purpose: its name never gets narrower than its longest word (min-width auto, break-word) and its controls, one group (.mail-list-head-tools), move to the next line together.',
  'apps/mail/MailMessageList.tsx mail-list-head': 'The same wrapping mail list head as the grouped one (mail.css .mail-list-head): the controls move under the name as one group, the name keeps its longest word.',
  'apps/mail/MailGroupedList.tsx mail-not-important-head': 'The same wrapping mail list section as the list head (mail-list-head): the controls move to the next line, the name keeps its longest word.',
  'apps/mail/MailReaderHead.tsx mail-reader-head': 'A vertical block: the subject line has a 240 px basis and wraps, and the toolbar moves under it when there is no room beside it.',
  'components/apps-page/BuiltinAppsGrid.tsx apps-detail-head': 'The app detail head with its big icon puts its buttons on their own line under the title, never beside it.',
  'components/apps-page/PluginDetail.tsx apps-detail-head': 'The plugin detail head, the same layout as the built-in one: buttons on their own line under the title.',
  'components/board/BoardStatusView.tsx bs-head': 'A plain block: its children stack vertically, so the buttons never share a line with the h2.',
  'components/tasks/TaskDetailPane.tsx tdp-head': 'A column on purpose: the h2 has its own full-width wrapping line under the project, watch and close row.',
  'components/tasks/SearchAskLine.tsx search-ask-head': 'The text is the agent\'s question, which wraps in full and, below a 400 px container, moves to its own full-width line under the Show button.',
  'components/sessions/SessionPanel.tsx session-panel-header': 'A two-line shell: the buttons are on line one, folded by useSessionHeaderFit; the title has line two to itself (useTitleRowTight below 440 px).',
  'components/sessions/DraftSessionPanel.tsx session-panel-header': 'The same two-line shell as the session panel: an empty tool row, then the title row, where the "for:" text gives way first.',
  'components/sessions/ThreadStackHeader.tsx thread-stack-header': 'A block shell of a row plus a subtitle; the inner row keeps its title block at least min(34%, 200px) wide beside the back button.',
  'components/sessions/ChatThreadRef.tsx chat-thread-card-head': 'The same wrapping row (flex-wrap, chat-thread-card.css): the title is its link and wraps whole, and the task\'s name at its end moves to a line of its own when the row is full.',
  'components/org/thread-light-head.tsx thread-light-head': 'A grid of two columns (thread-light-card.css): the title wraps whole in the first, which takes all the keys leave; on a narrow card the latest line has a row of its own under both.',
  'components/sessions/chat-card-lighter.tsx chat-lighter-head': 'A wrapping row (flex-wrap, thread-light-chat.css): the name is its link and wraps whole, its Request wraps whole beside it (on a narrow card on a line of its own under it), and the one other key, "Newer reply", never shrinks.',
  'components/sessions/chat-thread-card.tsx chat-thread-card-head': 'A wrapping row (flex-wrap, chat-thread-card.css) whose buttons on a full card are the title itself, the link that opens the thread, and the small pencil in its corner, over room of its own: it wraps whole under the state word. On a light card (chat-thread-card-light.tsx) its words and keys follow the title in the same wrapping row, the keys in a box that never shrinks (flex: none); a card narrower than 520 px (a container query) puts the keys at the end of the line of the title and the words on a line of their own, and a title too long for that line wraps whole beside the keys.',
  'components/sessions/SessionPathSelector.tsx sps-header': 'A column: the title and its hint each wrap on a line of their own. Its one control, the close key a phone layer shows, stands in the head\'s corner over 48 px of padding the two lines keep clear of (phone-session.css).',
  // Rows whose "title" is inside the one button, or that have no title to crush.
  'components/settings/SettingsFoldGroup.tsx settings-fold-group-heading': 'The only button is the full-width fold toggle that holds the title itself; nothing ever sits beside the title.',
  'components/routines/RoutinesView.tsx routine-group-heading': 'The whole h2 is one expand button holding the group name and count; no button sits beside it, and the name has its own truncation.',
  'components/sessions/BashToolCall.tsx chat-tool-block-header': 'A tool call row that is one button: "Bash" is a fixed four-letter label that never shrinks, and the command summary cuts with its own cue.',
  'components/org/OrgChartVp.tsx oc-vp-head': 'The row holds one child, the card\'s clickable body (oc-card-btn, a div the scan reads as a button); the name wraps inside it and the actions are below.',
  'components/sessions/SessionWebView.tsx session-code-header': 'The Web view\'s bar is an address form: its name "Web" is three fixed letters that never shrink (flex-shrink 0), the address field beside it gives way first (down to 80 px), and in a Web view narrower than 480 px the name is hidden (session-servers.css).',
  'components/sessions/ThreadPathBar.tsx tree-path-bar': 'A breadcrumb: every part is a button, there is no title for them to crush.',
  'components/org/ThreadWatchBar.tsx thread-watch-bar': 'A line of keys with no title: only as many as fit are drawn whole (thread-watch-fit.ts), the rest stand under "+3".',
  'components/common/MonthGrid.tsx dp-month-head': 'The month name sits between two arrow buttons in a box at least 210 px wide, which holds the longest name ("September 2026") whole.',
};
