/**
 * Every card and notice on the phone has the one visible X, `NoticeCloseButton`
 * (ios-native/Walnut/Views/Shared/Notices/NoticeCloseButton.swift), as the web's `NoticeClose` does
 * (tests/web/notice-close-guard.test.ts). On 2026-11-22 a card had no X and could not be dismissed;
 * on 2026-11-23 a question card over a session chat could not be folded away.
 * Closing never answers: a state banner hides until its words
 * change (`ClosableNotice`), a toast or a receipt goes now, a card that waits on an answer folds to
 * one line (`AskFold`).
 *
 * The members are read from the source, so a new one fails here until it has the X:
 *   1. every Swift view under ios-native/Walnut whose type name ends in Banner, Notice, Toast, Strip,
 *      Card, Callout or Line draws `NoticeCloseButton` in its own body, has it drawn beside it by
 *      the view named in CLOSED_BY, or is in NOT_A_NOTICE with why;
 *   2. every member found by hand (2026-11-27 inventory: a banner drawn by a function, a hint, a
 *      UIKit strip) keeps its X, named by the X's accessibility id;
 *   3. no view draws an X glyph of its own outside the shared button, except the closes in
 *      OWN_XMARK (a sheet's or a panel's close, a recording's cancel), which are not a notice's.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { codeLines } from './ios-ui-standard-scan'

const APP = path.resolve(import.meta.dirname, '../../ios-native/Walnut')
const SHARED = 'Views/Shared/Notices/NoticeCloseButton.swift'

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swiftFiles(p) : e.name.endsWith('.swift') ? [p] : []
  })
}

const files = swiftFiles(APP)
  .map((f) => path.relative(APP, f).split(path.sep).join('/'))
  .sort()
const code = new Map(files.map((rel) => [rel, codeLines(fs.readFileSync(path.join(APP, rel), 'utf8')).join('\n')]))

const DRAWS_X = /\bNoticeCloseButton(?:\.uiButton)?\(/
const SUFFIX = /(?:Banner|Notice|Toast|Strip|Card|Callout|Line)$/

/** Each top-level type of a file, its body up to the next top-level declaration. */
function topLevelTypes(src: string): Array<{ name: string; header: string; body: string }> {
  const starts = [...src.matchAll(/^(?:(?:private|fileprivate|final|public)\s+)*(?:struct|class|enum|extension)\s+(\w+)([^\n{]*)/gm)]
  return starts.map((m, i) => ({
    name: m[1],
    header: m[2],
    body: src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : src.length),
  }))
}

/** A type named like a notice that is not one: why it has no X. */
const NOT_A_NOTICE: Record<string, string> = {
  'Views/Calendar/CalendarWeekStrip.swift:CalendarWeekStrip': 'the calendar\'s row of days, a control of the page',
  'Views/Chat/ComposerFileCard.swift:ComposerFileCard': 'an attached file in the composer: its cross removes the file, it is not a notice',
  'Views/Chat/MessageRow.swift:NotificationCard': 'a message of the transcript, folded by its own chevron',
  'Views/Inbox/EmailItemCard.swift:EmailItemCard': 'a letter\'s content (an email item), not a notice over the page',
  'Views/Org/OrgThreadsView.swift:OrgThreadCard': 'a thread of the Threads list: the list\'s content, moved by its own actions',
  'Views/Org/OrgAckStayViews.swift:OrgKeptHereLine': 'a line of a thread\'s card: what was done there is on this phone and not saved yet; it goes once it is',
  'Views/Shared/VoicePanelStrip.swift:VoicePanelStrip': 'voice mode is on under this panel: it may not be closed while the microphone is open, its button turns voice mode off',
  'Views/Sessions/ThreadsOnlyFlights.swift:ThreadsOnlyPendingCard': 'his message on its way to its thread, in Pending triage: the list\'s content, replaced by its thread\'s card',
  'Views/Sessions/Changes/SessionFileDiffView.swift:DiffCommentCard': 'a review comment on a line of a diff: its cross deletes the comment',
  'Views/Tasks/TaskPropertyRows.swift:TaskPropertyCard': 'a group of a task\'s fields on its detail page',
  'Views/Tasks/TeamStatusViews.swift:TaskStatusCard': 'a task\'s status block on its page, content of the page',
  'Views/Shared/Notices/NoticeWindow.swift:SwipeAwayCard': 'the swipe around a NoticeCard, which draws the X',
  [`${SHARED}:ClosableNotice`]: 'the shared hide-until-it-changes wrapper; its content draws the X',
  [`${SHARED}:AskFoldLine`]: 'the folded form of an ask: a tap on it opens the card again, whose X folds it',
}

/** A notice whose X is drawn beside it by another view: that file and the X's id. */
const CLOSED_BY: Record<string, { file: string; id: string; why: string }> = {
  'Demo/DemoChrome.swift:DemoBanner': {
    file: 'Demo/DemoChrome.swift', id: '"demo.banner.close"',
    why: 'the label is the family\'s badge; DemoModeChrome lays the X over its band',
  },
}

/**
 * Members a name scan cannot find, by the X's id in their file (an interpolated id as it is written
 * in the source). One entry per member of the 2026-11-27 inventory that has no notice-like type.
 */
const MEMBERS: Record<string, string[]> = {
  'Views/Chat/ChatView.swift': [
    '"chat.questionBanner.close"',
    'accessibilityID: "chat.offlineBanner"',
    'accessibilityID: "chat.errorBanner"',
  ],
  'Views/Sessions/SessionConversationView.swift': [
    'accessibilityID: "session.offlineBanner"',
    'accessibilityID: "session.errorBanner"',
    'accessibilityID: "session.lifecycleError"',
    'accessibilityID: "session.lifecycleConfirmation"',
  ],
  'Views/Sessions/NewSessionChatView.swift': ['accessibilityID: "newSessionChat.errorBanner"'],
  // The refused start's note at the accessibility sizes, shared by today's draft and the new-task
  // sheet (NewSessionErrorNote).
  'Views/Sessions/ProjectFirstPage.swift': ['"newSessionChat.createError.close"'],
  'Views/Tasks/TasksView.swift': ['accessibilityID: "tasks.offlineBanner"'],
  'Views/Tasks/TasksTabView.swift': ['accessibilityID: "calendar.offlineBanner"'],
  'Views/Notes/NotesView.swift': ['accessibilityID: "notes.offlineBanner"'],
  'Views/Notes/NoteEditorView.swift': ['accessibilityID: "note.offlineBanner"'],
  'Views/Chat/ComposerView.swift': [
    'id: "chat.disabledNotice"',
    'id: "chat.queueNotice"',
    'id: "chat.imageNotice"',
    'id: "chat.cameraNotice"',
    'id: "chat.fileNotice"',
  ],
  'Views/Shared/VoiceInputControls.swift': [
    '"\\(idPrefix).voiceErrorDismiss"',
    '"\\(idPrefix).voicePendingDismiss"',
    '"\\(idPrefix).voiceFailedDismiss"',
  ],
  'Views/Shared/ReplyPictures.swift': ['"\\(idPrefix).pictureNotice.close"'],
  'Views/Org/OrgThreadsView.swift': ['NoticeCloseButton("\\(id).close")'],
  'Views/Sessions/PermissionRequestCard.swift': ['"session.permissionCard.close"', '"session.askQuestionCard.close"'],
  'Views/Tasks/ActionNeededView.swift': ['"action.fold.\\(item.id)"'],
  'Views/Tasks/FocusSpaceViews.swift': ['"tasks.focus.banner.close"'],
  'Views/Inbox/InboxFilterBar.swift': ['"inbox.filterOn.close"', '"inbox.readRetryNotice.close"'],
  'Views/Inbox/LetterThreadView.swift': ['"inbox.letter.replyStatus.close"'],
  'Views/Inbox/LetterReaderView.swift': ['"inbox.letter.decision.close"', '"inbox.letter.answered.close"'],
  'Views/Sessions/SessionQueueViews.swift': ['"session.queue.close"', '"session.queue.notice.close"', '"\\(identifier).close"'],
  'Views/Calendar/CalendarMonthView.swift': ['"calendar.deniedHint.close"'],
  'Views/Settings/RoutinesView.swift': ['"routines.refreshError.close"', '"routines.rowErrorDismiss.\\(job.id)"'],
  'Views/Shared/HoldsNavigation.swift': ['"nav.held.close"'],
  'Demo/DemoChrome.swift': ['"demo.banner.close"'],
  'Talk/TalkSetupView.swift': ['"talk.unsent.sent.close"'],
  'Timeline/TimelineIslandResult.swift': ['NoticeCloseButton.uiButton("chat.islandResult.close")'],
  'Views/Shared/Notices/NoticeCard.swift': ['NoticeCloseButton("\\(identifier).close"'],
}

/** An X glyph drawn by a view itself: count per file, and why it is not a notice's close. */
const OWN_XMARK: Record<string, { count: number; why: string }> = {
  [SHARED]: { count: 1, why: 'the one X itself (`symbol`)' },
  'Views/Chat/ComposerView.swift': { count: 1, why: 'Symbol.cancel: the recording bar\'s cancel, which drops a take' },
  'Views/Shared/VoiceInputControls.swift': { count: 1, why: 'the recording bar\'s cancel, which drops a take' },
  'Views/Sessions/VoiceModeBar.swift': { count: 1, why: 'voice mode\'s cancel recording key' },
  'Views/Shared/VoiceDictation.swift': { count: 1, why: 'a menu row: Discard recording' },
  'Core/MenuSymbols.swift': { count: 1, why: 'draws nothing: the Discard recording menu row\'s symbol, read at launch so a long press finds it warm' },
  'Views/Chat/Camera/CameraCaptureView.swift': { count: 1, why: 'the camera\'s own close, on a full screen' },
  'Views/Chat/PillSheet.swift': { count: 1, why: 'a sheet\'s toolbar close' },
  'Views/Org/OrgLightBar.swift': { count: 1, why: 'the lighter Threads sheet\'s own way out, the round X of its bar' },
  'Views/Org/OrgThreadPlacesView.swift': { count: 1, why: 'beside the Filter key, takes his choice of places back: a key of a row of keys, no notice\'s close' },
  'Views/Org/OrgCardScreen.swift': { count: 1, why: 'the same way out of that sheet, in the bar of its Card view' },
  'Talk/TalkPanel.swift': { count: 1, why: 'the Talk panel\'s close, a sheet of its own' },
  'Markdown/FormatDrawer.swift': { count: 1, why: 'the format drawer\'s close, a panel over the keyboard' },
  'Views/Shared/ComposerSuggestList.swift': { count: 1, why: 'closes the suggestion list, a menu' },
  'Views/FilePreviewDockBar.swift': {
    count: 1,
    why: 'the docked preview\'s close, a 30 pt key on a capsule bar over the composer whose geometry FilePreviewDockTests pins (a wider X once sat under Send)',
  },
  'Timeline/TimelineFileAttachment.swift': { count: 1, why: 'removeSymbol: removes an attached file' },
  'Views/Artifacts/ArtifactListView.swift': { count: 1, why: 'takes one link or file off a list, a key of its row' },
}

describe('iOS: every card and notice has the one X', () => {
  const named = files.flatMap((rel) =>
    topLevelTypes(code.get(rel)!)
      .filter((t) => SUFFIX.test(t.name) && /:\s*[^{]*\b(?:View|UIView)\b/.test(t.header))
      .map((t) => ({ key: `${rel}:${t.name}`, rel, ...t })))

  it('finds the notices by their names', () => {
    expect(named.map((t) => t.name)).toEqual(expect.arrayContaining([
      'OfflineBanner', 'ErrorBanner', 'ConfirmationBanner', 'NoticeCard', 'PermissionRequestCard',
      'AskUserQuestionCard', 'FocusSpaceBanner', 'DemoBanner', 'InboxFilterOnNotice', 'InboxReadRetryNotice',
      'SessionQueueStrip', 'QueueUndoLine', 'NavigationHeldLine', 'LetterReplyStatusLine', 'ReplyPictureStrip',
    ]))
  })

  it('each one draws NoticeCloseButton, has it drawn beside it, or says why it is not a notice', () => {
    const missing = named
      .filter((t) => !NOT_A_NOTICE[t.key] && !CLOSED_BY[t.key] && !DRAWS_X.test(t.body))
      .map((t) => `ios-native/Walnut/${t.key}`)
    expect(missing, `Give each one NoticeCloseButton (Views/Shared/Notices/NoticeCloseButton.swift):\n${missing.join('\n')}`).toEqual([])
    for (const [key, by] of Object.entries(CLOSED_BY)) {
      expect(code.get(by.file) ?? '', `${key}: its X ${by.id} is gone from ${by.file}`).toContain(by.id)
    }
  })

  it('the lists name types that still exist', () => {
    const keys = new Set(named.map((t) => t.key))
    for (const key of [...Object.keys(NOT_A_NOTICE), ...Object.keys(CLOSED_BY)]) {
      expect(keys.has(key), `${key} is listed but no longer found: remove it`).toBe(true)
    }
  })

  it('every member found by hand keeps its X', () => {
    const missing: string[] = []
    for (const [rel, ids] of Object.entries(MEMBERS)) {
      const src = code.get(rel)
      expect(src, `ios-native/Walnut/${rel} is gone`).toBeDefined()
      for (const id of ids) if (!src!.includes(id)) missing.push(`ios-native/Walnut/${rel}: ${id}`)
      expect(DRAWS_X.test(src!) || ids.some((id) => id.startsWith('accessibilityID:')), rel).toBe(true)
    }
    expect(missing).toEqual([])
  })

  it('no view draws an X glyph of its own', () => {
    const counts: Record<string, number> = {}
    for (const rel of files) {
      const n = (code.get(rel)!.match(/"xmark"/g) ?? []).length
      if (n > 0) counts[rel] = n
    }
    const extra = Object.entries(counts)
      .filter(([rel, n]) => n > (OWN_XMARK[rel]?.count ?? 0))
      .map(([rel, n]) => `ios-native/Walnut/${rel}: ${n} "xmark" (allowed ${OWN_XMARK[rel]?.count ?? 0})`)
    expect(extra, `Draw a card's or notice's X with NoticeCloseButton, not a glyph of its own:\n${extra.join('\n')}`).toEqual([])
    const stale = Object.entries(OWN_XMARK)
      .filter(([rel, own]) => (counts[rel] ?? 0) < own.count)
      .map(([rel]) => rel)
    expect(stale, 'listed in OWN_XMARK but drawn less often: lower or remove the entry').toEqual([])
  })

  it('the one X: its look, its words and its id, in one place', () => {
    const shared = code.get(SHARED)!
    expect(shared).toMatch(/Image\(systemName: Self\.symbol\)\s*\.font\(\.caption\.weight\(\.semibold\)\)\s*\.foregroundStyle\(\.secondary\)\s*\.frame\(width: NoticeCard\.closeSide/)
    expect(shared).toContain('.accessibilityLabel(label)')
    expect(shared).toContain('.accessibilityIdentifier(accessibilityID)')
    expect(shared).toMatch(/label: String = "Dismiss"/)
    expect(code.get('Views/Shared/Notices/NoticeCard.swift')).toContain('static let closeSide: CGFloat = Theme.Control.target')
    // The 44 pt side has one home: no second constant beside NoticeCard's.
    const others = files.filter((rel) => /static let closeSide: CGFloat = 44\b/.test(code.get(rel)!))
    expect(others).toEqual([])
  })

  it('a composer notice row\'s X closes the row that is shown', () => {
    // 2026-11-27 inventory: with the owner's queue-full sentence on screen the X cleared only the
    // composer's own refusal, so the row stayed (an X that did nothing).
    const composer = code.get('Views/Chat/ComposerView.swift')!
    expect(composer).toMatch(/if let owner = shownOwnerNotice \{ closedOwnerNotice = owner \}/)
    expect(composer).toMatch(/ownerNotice\.flatMap \{ \$0 == closedOwnerNotice \? nil : \$0 \}/)
  })

  it('a card that waits on an answer folds; its X never answers', () => {
    for (const rel of ['Views/Sessions/PermissionRequestCard.swift', 'Views/Tasks/ActionNeededView.swift', 'Views/Inbox/LetterReaderView.swift']) {
      expect(code.get(rel), rel).toMatch(/\bAskFold\(/)
    }
    const permission = code.get('Views/Sessions/PermissionRequestCard.swift')!
    const x = /NoticeCloseButton\("session\.permissionCard\.close"[^)]*\)\s*\{([^}]*)\}/.exec(permission)
    expect(x?.[1].trim()).toBe('folded = true')
  })
})
