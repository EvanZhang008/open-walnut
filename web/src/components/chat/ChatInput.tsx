import { memo, useContext, useState, useRef, useCallback, useEffect, useMemo, type KeyboardEvent, type DragEvent, type ClipboardEvent, type RefObject, type CSSProperties, useLayoutEffect } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { countRender } from '@/utils/render-count';
import { RegionErrorBoundary } from '@/components/common/RegionErrorBoundary';
import { NoticeClose } from '@/components/common/NoticeClose';
import { ICON_AT, ICON_BOOKMARK, ICON_CHAT, ICON_HISTORY, ICON_NOTE, ICON_READ_SPLIT, ICON_SEND, ICON_SKILL, ICON_SLIDERS, ICON_LIGHTNING, ICON_CROSS, ICON_STOP_FULL } from '@/components/common/Icons';
import { returnInsertsNewline } from './touch-return';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { searchCommands, getCommand } from '@/commands/index';
import type { SlashCommand } from '@/commands/types';
import type { ImageAttachment } from '@/api/chat';
import type { SlashCommandItem } from '@/api/slash-commands';
import { MAX_QUEUE_SIZE } from '@/hooks/useChat';
import { CommandPalette, type PaletteItem } from './CommandPalette';
import { DrawingPad } from './DrawingPad';
import { ComposerCamera, CameraMenuRow, useComposerCamera } from './camera/ComposerCamera';
import { detectSlashCommand } from './slash-trigger';
import { FileMentionPopup, type FileMentionHandle } from './FileMentionPopup';
import { MentionPalette, type MentionPaletteHandle } from './MentionPalette';
import { useRoomAbove } from '@/hooks/useRoomAbove';
import { composeDraft, composeRefs, inlineRefs, type InlineRefSplit, type RefTable } from './composer-refs';
import { fileRefsIn } from './composer-ref-pills';
import { useComposerPills } from './useComposerPills';
import type { NamedSpans } from './composer-ref-pills';
import { ComposerRefLayer } from './ComposerRefLayer';
import { relativeTo } from './mention-path';
import { routeMention } from './session-mention';
import { detectMention } from './mention-trigger';
import { arrowSwitchesTab } from './mention-sources-model';
import type { Task } from '@open-walnut/core';
import { StatusBadge } from '../common/StatusBadge';
import { MicButton, type MicControl } from '../common/MicButton';
import { useLeftTake } from './useLeftTake';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { claimDictation, forgetDictatedTakes, noteDictatedTake } from '@/utils/dictation-takes';
import { SendsVoiceNow, markedText, textBack } from '@/voice/said-now';
import { caretOf } from '@/utils/caret-put';
import { NO_AUTOFILL_PROPS } from '@/utils/no-autofill';
import { pasteRichTextAsMarkdown } from '@/utils/html-to-markdown';
import { DRAFT_FLUSH_EVENT, noteDraftWrite, type DraftFlushDetail } from '@/utils/unsaved-work';
import { cursorBack } from '@/utils/self-move-back';
import { sendingKept } from '@/utils/kept-attachments-key';
import { onDraftFollowed, takeFollowedDraft } from '@/utils/followed-draft';
import { claimFailedDraft, discardedSince, draftKeysChanged, draftSaveMark, draftSentBack, draftTaking, holdsWords, isSentDraftCopy, markDraftSent, onDraftSendNews, onPageGoing, readDraft, refusedInFront, refusedRowHolds, saveBoxWords, settleSentDraft, shownDraft, subscribeDraft, unmarkDraftSent, withoutWords, writeDraft, type DraftOrigin } from '@/utils/drafts';
import { ComposerDirectControl } from './ComposerDirectControl';
import { ComposerMoreMenu } from './ComposerMoreMenu';
import { PlusMenuActionRows } from './PlusMenuActionRows';
import { MenuHeading } from '@/components/common/MenuHeading';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { plusButtonLabel, selectPlusMenuAction, type PlusMenuAction, type PlusMenuChoice } from './plus-menu-actions';
import { PlusMenuChoiceRow } from './PlusMenuChoiceRow';
import { keepCommandFirst } from './leading-command';
import { placePrefill, type PrefillMode } from './prefill-place';
import type { ComposerControlsBarHandle } from './ComposerControlsBar';
import { IMAGE_ACCEPT, MAX_IMAGES, pastedImageFiles } from '@/components/common/image-attachments';
import { claimKeptKey, offerKept, releaseKeptKey, takeKeptKey, type FilesBox } from '@/components/common/kept-files-keeper';
import { keptAttachmentsKey, parseSavedAttachments, savedAttachments, sentImages, useComposerAttachments, type ComposerAttachment, type ComposerAttachments } from '@/components/common/composer-attachments';
import { ComposerAttachmentStrip } from './ComposerAttachmentStrip';
import { MAX_FILES, type UploadTarget } from '@/api/file-upload';
import { withAttachmentText } from '@/components/common/composer-clip';
import { isOfficeClipboardHtml } from '@/utils/html-to-markdown';
import { useFocusRequest } from '@/utils/focus-when-shown';
import { caretBackOnMount, caretGoesWith, sentFrom } from '@/utils/composer-caret-keep';
import {
  aroundTake, arrive, boxReplaced, composingSaid, compositionEnded, compositionStarted, followEdit, landRefined, landWords, noDictation, takeSettled,
  waitsForComposition, wordsLeave, type Arrival, type BoxWrite, type ComposerDictation, type Leaving,
} from '@/utils/dictation-landing';
import { caretOnEdgeLine, noteSentPrompt, recallPrompts, stepRecall, type RecallPos } from './prompt-recall';
import { composerDrawing, type DrawingPlace } from './drawing-place';
import { MenuCaret, ToggleSwitch } from '@/components/controls';
import { SESSION_NOTE_LABEL, SIDE_CHAT_LABEL } from './composer-words';
import { dropFitNextFrame, fitAfterCommit, fitAsked, fitNextFrame, fitTextarea, keptBoxFit, maxHeightOf, type FitRules } from '@/components/common/textarea-fit';
import { keyFit, styleKeeper } from './key-fit';
import { useSteadyProps } from './steady-props';
import { AfterSlotsDraw, ComposerSlotsProvider, slotsApart } from './composer-slots';
import { keptFitKey, useKeptFit } from '@/components/common/kept-fit';
import { afterLayout } from '@/utils/after-layout';
import { typingOutside } from '@/utils/focus-unless-typing';

// Picture types, limit, read and paste rule are shared with every answer box (image-attachments.ts).

/**
 * Format a selected path as an "@" reference token for insertion into the message.
 * Paths with spaces are quoted so the ref stays a single token. The consumer is
 * the Claude Code CLI on the other end (the message is sent as plain text) — Claude
 * Code natively understands @path / @"quoted path" mentions, so no Walnut-side parser
 * decodes this; it travels verbatim in the message body.
 */
function formatMentionPath(relPath: string): string {
  return /\s/.test(relPath) ? `@"${relPath}"` : `@${relPath}`;
}

/**
 * Read the persisted draft and turn its tags into inline tokens. The draft is
 * stored in its composed form (one key, tags in place), so a draft written by
 * another surface (composer-insert.ts parks a quoted reference there when no
 * panel is mounted) comes back as `@[label]` instead of raw markup in the box.
 */
function readDraftSplit(key: string | undefined): InlineRefSplit {
  // The words a box shows (drafts.ts shownDraft): never those of a send on its way or accepted.
  return inlineRefs(shownDraft(key));
}

/** The command palette's rows while it is closed. */
const NO_RESULTS: PaletteItem[] = [];

/** How long a person must stop typing before a message waiting for its uploads goes by itself. */
const AUTO_SEND_PAUSE_MS = 1500;

/** A drag that carries files from the desktop (not text, not a tab being moved). */
function dragHasFiles(e: globalThis.DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes('Files');
}

/**
 * Files let go of anywhere outside a box that takes them must not leave Walnut:
 * a browser opens a dropped file in place of the page. Installed once, by the
 * first composer that takes files.
 */
let pageDropGuarded = false;
function guardPageDrop(): void {
  if (pageDropGuarded || typeof window === 'undefined') return;
  pageDropGuarded = true;
  window.addEventListener('dragover', (e) => { if (dragHasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (dragHasFiles(e)) e.preventDefault(); });
}

// A draft's uploaded attachments are kept beside its words (composer-attachments.ts).
const attachmentsKeyOf = keptAttachmentsKey;

const notSending = (key: string | null | undefined, items: ComposerAttachment[]): ComposerAttachment[] => {
  const ids = key ? sendingKept.get(key) : undefined;
  return ids ? items.filter((a) => !ids.has(a.id)) : items;
};

/** A kept picture's bytes, read back from its upload, as base64 (null when it cannot be read). */
async function readUploadedPicture(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => { const v = String(reader.result ?? ''); resolve(v.includes(',') ? v.slice(v.indexOf(',') + 1) : null); };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch { return null; }
}

/** Uploaded attachments put back into a box. A send that inlines pictures (a new session's first
 *  message, a fork) needs their bytes, which are not kept: read them back from the upload. */
function bringAttachmentsBack(box: Pick<ComposerAttachments, 'restore' | 'fillImage'>, back: readonly ComposerAttachment[]): void {
  box.restore([...back]);
  for (const a of back) {
    if (a.kind !== 'image' || !a.image?.url || a.image.data) continue;
    void readUploadedPicture(a.image.url).then((data) => { if (data) box.fillImage(a.id, data); });
  }
}
/** The ones a box took already (ChatInputProps.attachmentsBack). */
const attachmentsTakenBack = new WeakSet<ComposerAttachment>();

/**
 * The boxes in one session panel that take dropped files. The panel has one set
 * of listeners; a drop on it goes to the panel's main box (the composer under
 * the conversation), else to the box that joined last, decided at the drop, so
 * a box that goes away hands the panel to the others.
 */
interface DropEntry { primary: boolean; take: (files: FileList) => void }
const dropZones = new Map<HTMLElement, { entries: DropEntry[]; leave: () => void }>();
function joinDropZone(zone: HTMLElement, entry: DropEntry): () => void {
  let z = dropZones.get(zone);
  if (!z) {
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    // Enters and leaves pair up as the pointer crosses the panel's children: the
    // drag is over the panel while more entered than left.
    let depth = 0;
    const hide = () => { clearTimeout(hideTimer); depth = 0; delete zone.dataset.fileDrop; };
    const onEnter = (e: globalThis.DragEvent) => { if (dragHasFiles(e)) { depth++; zone.dataset.fileDrop = 'over'; } };
    const onLeave = (e: globalThis.DragEvent) => {
      if (!dragHasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) hide();
    };
    const onOver = (e: globalThis.DragEvent) => {
      if (!dragHasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      zone.dataset.fileDrop = 'over';
      // A drag that ends outside the window sends no leave here: dragover stops,
      // and after a while with none the overlay goes. Far longer than the gap
      // between two dragovers of a pointer held still (about 350 ms).
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 2000);
    };
    const onDrop = (e: globalThis.DragEvent) => {
      hide();
      // A drop on a box is that box's own (its React handlers).
      const inComposer = e.target instanceof Element && !!e.target.closest('.chat-input-container');
      if (!dragHasFiles(e) || e.defaultPrevented || inComposer) return;
      const entries = dropZones.get(zone)?.entries ?? [];
      const to = entries.find((x) => x.primary) ?? entries[entries.length - 1];
      const files = e.dataTransfer?.files;
      if (!to || !files || files.length === 0) return;
      e.preventDefault();
      to.take(files);
    };
    zone.addEventListener('dragenter', onEnter);
    zone.addEventListener('dragleave', onLeave);
    zone.addEventListener('dragover', onOver);
    zone.addEventListener('drop', onDrop);
    zone.addEventListener('dragend', hide);
    z = {
      entries: [],
      leave: () => {
        hide();
        zone.removeEventListener('dragenter', onEnter);
        zone.removeEventListener('dragleave', onLeave);
        zone.removeEventListener('dragover', onOver);
        zone.removeEventListener('drop', onDrop);
        zone.removeEventListener('dragend', hide);
      },
    };
    dropZones.set(zone, z);
  }
  z.entries.push(entry);
  return () => {
    const cur = dropZones.get(zone);
    if (!cur) return;
    cur.entries = cur.entries.filter((x) => x !== entry);
    if (cur.entries.length === 0) { cur.leave(); dropZones.delete(zone); }
  };
}

function writeKeptAttachments(key: string | null | undefined, items: ComposerAttachment[]): void {
  const k = attachmentsKeyOf(key);
  if (!k) return;
  try {
    // Progress re-renders the box often; only a change in what is kept is written.
    const had = localStorage.getItem(k), v = items.length > 0 ? JSON.stringify(items) : null;
    if (v === had) return;
    if (v !== null) localStorage.setItem(k, v); else localStorage.removeItem(k);
    if ((v === null) !== (had === null)) draftKeysChanged();
  } catch { /* quota or storage off: they stay in the box */ }
}

function readKeptAttachments(key: string | null | undefined): ComposerAttachment[] {
  const k = attachmentsKeyOf(key);
  if (!k) return [];
  try { return parseSavedAttachments(localStorage.getItem(k)); } catch { return []; }
}

interface ChatInputProps {
  /** Test ids of its text box and its send button (a box embedded in a card names its own). */
  inputTestId?: string;
  sendTestId?: string;
  /** May return a Promise<boolean> — false means the send failed and the draft must be preserved.
   *  `origin` names the draft the words came from: a later Retry of a failed send settles it. */
  onSend: (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => void | Promise<boolean>;
  /**
   * Where files other than pictures go: given, the box takes any file (a log, a
   * PDF, a zip), uploads it as it is attached, and the sent text names its saved
   * path under the `[Files attached …]` header (api/file-upload.ts). A live
   * session's id sends them to its host; `{}` (no session yet) to this machine.
   * Absent, the box takes pictures only.
   */
  fileTarget?: UploadTarget;
  /** Where Draw saves its drawing when the composer names no task or session of its own (drawing-place.ts). */
  drawingTarget?: DrawingPlace;
  onCommand?: (cmd: SlashCommand, args?: string) => void;
  onStop?: () => void;
  onInterruptSend?: (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => void | Promise<boolean>;
  /** The Send menu's "Send in split": called right before the message is sent as
   *  usual (onSend), so the session's chat splits first and its reading pane keeps
   *  what the reader sees now (reader-split.tsx). Absent: no such item. */
  onSendInSplit?: () => void;
  /** The Send menu's "Save for later": the box's words and pictures are put aside instead of
   *  sent (useSavedMessages); false keeps them in the box. Absent: no such item. */
  onSaveForLater?: (text: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** What sits right above the composer card (the saved messages, SavedStrip). */
  savedSlot?: React.ReactNode;
  /** One line right over the box, under every strip above it (voice conversation: the passage being read aloud). */
  overBoxSlot?: React.ReactNode;
  disabled?: boolean;
  /**
   * Nothing can be sent right now (a host replica's console while the Mac that
   * runs this session is away), but the composer stays as it is: the box keeps
   * its text, images, focus and an IME composition in progress, and only the
   * send controls (the send / stop cluster, the controls slot, the send slot)
   * are hidden. Enter does nothing. Unlike `disabled`, which disables the box
   * itself and so blurs it. The owner says why next to the composer.
   */
  sendBlocked?: boolean;
  /**
   * The send key reads off (grey, aria-disabled) while a click or Enter still runs onSend: the owner
   * answers it with why it does not start (the v6 new task draft's Start on a place that cannot run).
   */
  sendOff?: boolean;
  /** Shift+Enter, after the mention and command menus and the IME had it: true takes it (no new line). */
  onShiftEnter?: () => boolean;
  isStreaming?: boolean;
  focusedTaskTitle?: string;
  /** Task object for inline context pill inside the input box */
  focusedTask?: Task | null;
  /** Callback to clear the focused task */
  onClearFocus?: () => void;
  queueCount?: number;
  placeholder?: string;
  /** The box's name for a screen reader and tests, when its placeholder is short or empty. */
  label?: string;
  /**
   * ONE-LINE composer: the text row and a single send button, no controls row.
   *
   * For a lightweight spot where a full composer is more furniture than the
   * conversation it carries (the ✦ search card's follow-up window). Dropped: the
   * "+" attachment menu, the mic, the controls slot and the send split-menu —
   * everything those reach is still there in the full session column, one click
   * away. Enter still sends, drafts still persist, and the primary button still
   * becomes Stop while a turn streams with an empty box.
   */
  compact?: boolean;
  /**
   * LIGHT composer: the text box, the mic and send, nothing else. No "+" menu
   * and no controls slot (mode, model): a page of Tree Mode other than the main
   * conversation sends with the session's settings as they are, so attachment,
   * mode and model controls belong to the main conversation only. Pasting a
   * picture still attaches it.
   */
  light?: boolean;
  showCommands?: boolean;
  /** Session-mode: external slash commands for autocomplete. Selecting inserts text instead of executing. */
  sessionCommands?: SlashCommandItem[];
  /** Callback to search/filter session commands (provided by useSlashCommands hook). */
  searchSessionCommands?: (query: string) => SlashCommandItem[];
  /** Session-mode: force a re-scan of skills/commands (e.g. after creating one remotely). */
  onRefreshSessionCommands?: () => void;
  /** Session-mode: fired each time the "/" palette OPENS — the list owner
   *  revalidates a stale or degraded list in the background. */
  onSessionCommandsPaletteOpen?: () => void;
  /** Session-mode: where the list came from / whether the host was reachable.
   *  Drives the palette footer note (e.g. "descriptions unavailable, retrying"). */
  sessionCommandsStatus?: { source: 'cli' | 'discovery'; degraded: boolean; stillLoading?: boolean };
  /** Session-mode: control commands like /model are intercepted and trigger UI actions */
  onControlCommand?: (command: string) => void;
  /**
   * The FINAL dictated text is about to be written in here, which takes focus — and
   * the browser answers a focus move by collapsing whatever the user had selected
   * elsewhere on the page. Called just BEFORE that, so a host that cares can act on
   * the selection while it still exists (the session panel turns the selected passage
   * into the composer's thread anchor, so speaking a question about a passage no
   * longer loses the passage). NOT called for live drafts: those change the text only
   * and never touch focus, so the selection outlives them. Idempotent all the same
   * (a stop can deliver a provisional result and then a refinement).
   */
  onDictationInsert?: () => void;
  /** localStorage key for persisting draft text. When set, input value is saved on change (debounced) and restored on mount. */
  draftKey?: string;
  /** false: nothing reads this draft key after a reload (a new-session draft's key is
   *  swept on load), so a reload or restart would lose the text and it still counts as unsaved. */
  draftKeptOnReload?: boolean;
  /** Shift+Tab handler — sessions use it to cycle the permission mode. */
  onToggleMode?: () => void;
  /** Root dir for "@" file mentions. When set, typing "@" opens a file picker. */
  mentionCwd?: string;
  /** SSH host for "@" mentions (undefined = local). */
  mentionHost?: string;
  /** Enables the Tasks group in the "@" palette. Picking a task INSERTS an
   *  inline `@[title]` reference where the "@" was (a `<task-ref/>` tag in the
   *  sent message) — nothing is routed; the current session's agent decides
   *  what to do with it. */
  enableEntityMention?: boolean;
  /** The session this composer talks to — its task is left out of the Tasks group. */
  sessionMentionSelfId?: string;
  /** A composer with no session yet but a task it will attach to (a bound
   *  draft) — that task is left out of the Tasks group. */
  mentionSelfTaskId?: string;
  /** External prefill: text to drop into the input (e.g. an agent-builder template). */
  prefillText?: string;
  /** Bump this (monotonic, >0) to apply prefillText — replaces the input + focuses,
   *  WITHOUT sending. Keyed on the nonce so the same text can be re-applied. */
  prefillNonce?: number;
  /** 'keep-draft' puts prefillText BEFORE whatever is already typed instead of
   *  replacing it. For injections the user waits on (a side thread's summary takes a
   *  model turn): they are invited to keep typing meanwhile, and replacing would eat
   *  both the text and its saved draft. 'append' puts it AFTER the typed text
   *  (separated by one space) with the caret at the end: a reference pill quoted
   *  in from elsewhere joins the sentence in progress. 'stack' (the transcript's
   *  Quote / Comment) leads like 'keep-draft' until the box holds a quote, then
   *  appends, so collected quotes keep their order. 'attach' and 'restore' keep the
   *  typed text too (prefill-place.ts has every rule). Default 'replace', the one
   *  mode that throws typed words away: only for a box that holds none, or a text
   *  built from what it holds. */
  prefillMode?: PrefillMode;
  /** What a Stop took back with its words (hooks/handed-back.ts): these join the box's attachments, each once. */
  attachmentsBack?: readonly ComposerAttachment[];
  /** Bump this (monotonic, >0) to focus the box and LEAVE THE DRAFT ALONE. The
   *  thread-anchor path needs this: "Ask about this passage" moves the user to the
   *  composer without writing the quote into it (the quote rides the chip and is
   *  composed at send time), so the prefill path would wipe what they had typed. */
  focusNonce?: number;
  /** Extra controls rendered in the card's bottom row, between the "+" and the
   *  mic/send cluster (e.g. the session's Bypass / btw / Note text buttons). */
  controlsSlot?: React.ReactNode;
  /** A second exit for the text, rendered right before the send arrow (after the
   *  mic) so the two ways out sit together: the draft's "Save as task". A function gets
   *  `canSend` (the send arrow's own "is there anything to send"), for a slot that sends too. */
  sendSlot?: React.ReactNode | ((state: { canSend: boolean }) => React.ReactNode);
  /** Voice conversation's live words (useVoiceConversation): while set they stand in the box as a
   *  dictation draft, at the caret, the rest of the draft left alone; back to null, they leave it
   *  (the take was sent by voice, or dropped). */
  voiceText?: string | null;
  /** A removable chip at the top of the box saying where the send goes (the
   *  session's question target). The owner renders it, × included. */
  contextPill?: React.ReactNode;
  /** The session note: the top band of the composer card, above everything else in it
   *  (SessionNotesBar), so the note and the box are one element. */
  noteSlot?: React.ReactNode;
  /** Mounted controls shared by the add menu and the composer's direct buttons. */
  addMenuControls?: {
    handleRef: RefObject<ComposerControlsBarHandle | null>;
    ids: string[];
  };
  /** READ-ONLY mirror of the composed text, for `controlsSlot` controls that need
   *  to react to it (e.g. enabling a "save as task" button once something is typed).
   *  This does NOT make the input controlled, it only reports, as the box is written: every
   *  text put in it (a key, a draft restore, a prefill, dictated words, the words of a send
   *  that did not go) and every emptying; a send's own once its handler has returned, and
   *  words that came from another box or window once what brought them is done. The same text is
   *  not told twice in a row, and it is told trimmed, so a space added at the end tells nothing. */
  onValueChange?: (text: string) => void;
  /** Plain "@Name" spans drawn as pills (a topic's members, TopicComposer); keep it stable (useMemo). */
  namedPills?: NamedSpans;
  /** Let an EMPTY composer send. Only an owner that gives '' a meaning sets it: a
   *  bound draft sends its task's title, a fork just branches. Enter counts too. */
  allowEmptySend?: boolean;
  /** Resting title of the send arrow, when "Send" undersells it (a draft's arrow
   *  STARTS a session, FORKS one, or ASKS Walnut). Streaming titles still win. */
  sendTitle?: string;
  /**
   * On/off rows for the "+" menu, under their own divider below Shortcuts.
   *
   * ChatInput owns the ROW (so every toggle looks the same and obeys the menu
   * rules in web/src/AGENTS.md) and the caller owns the MEANING — this component
   * stays ignorant of any one feature. Rows are fixed height in both states: a
   * menu whose height changes because the user interacted with it is the inline-
   * growth bug those rules exist to prevent.
   *
   * Pass nothing on surfaces where the setting does not apply. A switch that does
   * not affect the composer you are looking at is worse than no switch.
   */
  plusMenuToggles?: Array<{
    id: string;
    label: string;
    on: boolean;
    /** Hover text — the one place to explain the cost of turning it on. */
    title?: string;
    onToggle: (next: boolean) => void;
    /**
     * The menu is opening and is about to draw this row: load whatever backs `on`.
     *
     * Exists so a setting does not have to be fetched when the composer MOUNTS.
     * Opening a draft column is a network-free path (it is what the parse burst
     * starved), and a switch is only looked at once the menu is open.
     */
    onMenuOpen?: () => void;
  }>;
  /**
   * Command rows for the "+" menu, under their own divider between Shortcuts
   * and the toggles. Same split as `plusMenuToggles`: ChatInput owns the ROW
   * (look, menu rules, close-on-select) and the caller owns the MEANING, so this
   * component never learns what any action does. Selecting an enabled row
   * closes the menu FIRST and then calls `onSelect` with the "+" button as the
   * anchor, so whatever the caller opens can be placed against it on the same
   * frame the menu goes away. A disabled row still renders (its title says
   * why); its click is a no-op and the menu stays open.
   */
  plusMenuActions?: PlusMenuAction[];
  /** Rows of This task that pick one of a few values in a flyout (PlusMenuChoice): the owner says what a pick does. */
  plusMenuChoices?: PlusMenuChoice[];
  /** The session this composer sends to: ArrowUp in an empty box brings back the
   *  person's earlier messages in it (prompt-recall.ts). Unset: no recall. */
  promptRecallKey?: string;
}

/** The message box keeps its own crash: the conversation above it and the rest of
 *  the page stay, and Retry mounts it again (its draft is kept under draftKey). */
export function ChatInput(props: ChatInputProps) {
  // Its owner draws for what the box does not show (a task written, a card around it): the box then does not
  // (steady-props.ts), and a node the owner puts in it draws in its own place (composer-slots.tsx).
  const { nodes, rest } = slotsApart(props);
  const steady = useSteadyProps(rest);
  return (
    <RegionErrorBoundary region="composer" compact ids={{ draftKey: props.draftKey }} resetKey={props.draftKey}>
      <ComposerSlotsProvider nodes={nodes}>
        <ComposerBody {...steady} />
      </ComposerSlotsProvider>
    </RegionErrorBoundary>
  );
}
/** Drawn for its own text and for props that say something else, never for a draw of its owner alone. */
const ComposerBody = memo(ChatInputBody);

/**
 * The box's text changed and no dictation wrote it: a key, a paste, a shortcut or a prompt put
 * in for the person, a completion. THE one place the dictation's places and the typed record
 * follow the text, by what changed since the last text seen here, so a change that comes
 * through both an input event and applyText is followed once. Nothing else moves them: the
 * Schedule prompt did, by hand, and with this they moved twice (2026-12-18).
 * `caret`: the box's caret after the person's own edit. `inFlight`: the mic is busy.
 */
function followBox(dictationRef: { current: ComposerDictation }, shownTextRef: { current: string }, next: string, caret: number | null, inFlight: boolean): void {
  dictationRef.current = followEdit(dictationRef.current, shownTextRef.current, next, caret, inFlight);
  shownTextRef.current = next;
}

/** What the composer keeps for the end of a composition: the number of the latest one to start, and this render's way to land what waited. */
interface CompositionEnd { seq: number; land: () => void }

/**
 * A composition in the box is over (its end was heard, or the engine said so another way): what
 * waited for it lands in a task of its own. The engine's last input event of the composition
 * has been taken in by then (followBox), whichever of the two an engine sends first. Each
 * composition has a number, so nothing lands if a new one began meanwhile.
 */
function landAfterComposition(end: { current: CompositionEnd }): void {
  const seq = end.current.seq;
  setTimeout(() => { if (end.current.seq === seq) end.current.land(); }, 0);
}

/**
 * The whole box holds another text now (another draft, a message put back, an emptied box): no
 * place of a dictation is in it and no input method composes in it. Words that still wait
 * land in the next task (utils/dictation-landing.ts boxReplaced says why they are kept).
 */
function replaceBox(dictationRef: { current: ComposerDictation }, shownTextRef: { current: string }, next: string, end: { current: CompositionEnd }): void {
  dictationRef.current = boxReplaced(dictationRef.current);
  shownTextRef.current = next;
  if (waitsForComposition(dictationRef.current)) landAfterComposition(end);
}

function ChatInputBody({ onSend, onCommand, onStop, onInterruptSend, onSendInSplit, onSaveForLater, savedSlot, overBoxSlot, disabled, sendBlocked, isStreaming, focusedTaskTitle, focusedTask, onClearFocus, sendOff, onShiftEnter, queueCount, placeholder, label, compact, light, showCommands = true, sessionCommands, searchSessionCommands, onRefreshSessionCommands, onSessionCommandsPaletteOpen, sessionCommandsStatus, onControlCommand, onDictationInsert, draftKey, draftKeptOnReload = true, onToggleMode, mentionCwd, mentionHost, enableEntityMention, sessionMentionSelfId, mentionSelfTaskId, prefillText, prefillNonce, prefillMode = 'replace', attachmentsBack, focusNonce, controlsSlot, sendSlot, voiceText, contextPill, noteSlot, addMenuControls, onValueChange, plusMenuToggles, plusMenuActions, plusMenuChoices, allowEmptySend, sendTitle: sendTitleProp, fileTarget, drawingTarget, promptRecallKey, inputTestId, sendTestId, namedPills }: ChatInputProps) {
  countRender('ChatInput');
  // ONE read of the persisted draft, split once for both pieces of state below.
  const [initialDraft] = useState(() => readDraftSplit(draftKey));
  // A page switch in a session hands all these the values they mostly hold already: a set that
  // changes nothing must not draw the composer again (useSetOnChange).
  const [value, setValue] = useSetOnChange(initialDraft.body);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /**
   * What each `@[label]` token in the box stands for (composer-refs.ts).
   * INVARIANT: `value` (what the textarea shows) never contains a ref tag; a tag
   * is shown as its token and rejoins the text only when the message is composed
   * (`composeRefs`). Every write to `value` goes through `applyText`. A ref, not
   * state: nothing renders from it, and the composed text is derived from `value`,
   * which changes whenever the table does.
   */
  const tableRef = useRef<RefTable>(initialDraft.table);
  // The words the box last took from the store (its mount, a new key): untouched while it shows them.
  const loadedRef = useRef(composeDraft(initialDraft.body, initialDraft.table));
  // Mounted: a send that settles after its box went has no box to restore into (its send news does it).
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  // The file references the picker wrote (drawn as pills; a path typed by hand stays
  // text). A draft that comes back whole (mount, restore, prefill) brings its paths.
  const pickedFilesRef = useRef<Set<string>>(new Set(fileRefsIn(initialDraft.body)));
  // Mirror for effects keyed on something else (the prefill effect is keyed on
  // its nonce, so reading state there would read a stale render's values).
  const valueRef = useRef(value);
  /** The earlier message ArrowUp put in the box, while it is there untouched. */
  const recallRef = useRef<RecallPos | null>(null);
  /** The same, for the hint in the controls row: which one of how many. */
  const [recallShown, setRecallShown] = useState<{ index: number; total: number; text: string } | null>(null);
  valueRef.current = value;
  // What the box holds NOW. Every handler that rebuilds the text reads this, never the
  // `value` of the render it was made in: a render lags the keys under load, and a
  // text built from an older render puts back what was typed since (2026-11-11).
  const liveText = useCallback((): string => textareaRef.current?.value ?? valueRef.current, []);
  // The text the box held after its last change, typed or written: what its next change is read
  // against (followBox). Not `valueRef`, which a render made before a pending write sets back.
  const shownTextRef = useRef(initialDraft.body);
  // What the composer holds about dictation (utils/dictation-landing.ts): the span of text the
  // live draft owns, so each draft replaces the last instead of stacking; the last final words,
  // kept so a late refinement can find them and check they are untouched; what the person typed
  // in the box during the take; and the words that wait for an input method to finish composing.
  const dictationRef = useRef<ComposerDictation>(noDictation());
  // For the end of a composition (landAfterComposition).
  const compositionEndRef = useRef<CompositionEnd>({ seq: 0, land: () => {} });
  // The text the box was last fitted to: what the next text asks of its height is read against it
  // (key-fit.ts), as a full fit collapses the box to auto and lays the page out twice.
  const fittedTextRef = useRef<string | null>(null);
  // The box's style, read once in a run of keys, and the fit that reads it with the box's size.
  const [boxFit] = useState(() => { const style = styleKeeper(); return { style, rules: { max: (el) => style.read(el).max, overflow: true } satisfies FitRules }; });
  // The height the box was left at with its text and width, for the next time this draft's box is
  // drawn on this page (kept-fit.ts; an Org page visited again draws every composer anew).
  const boxKeeper = useKeptFit<{ height: string; overflowY: string }>(keptFitKey('composer-box', draftKey));
  // Drawn again with the text it was left with, the box is made at the height it was left at: set with
  // the box itself, among the commit's own writes. Written in a layout effect instead, it came between
  // the reads of the panels around it, and the next panel's scroll read laid the page out once more
  // (2026-12-13, Chromium, an Org page visited again). The same object every render: React writes it once.
  const [keptBox] = useState<CSSProperties | undefined>(() => {
    const was = draftKey ? boxKeeper.was : undefined;
    return was && was.drawnAs === initialDraft.body ? { height: was.shape.height, overflowY: was.shape.overflowY as CSSProperties['overflowY'] } : undefined;
  });
  /** The box's width as its width observer last saw it (0 before it has). */
  const boxWidthRef = useRef(0);
  // Fitted with every other box of the commit, once it has written all it writes and before the
  // frame paints (textarea-fit.ts), so a key's one read is of the page as the frame draws it.
  const fitForText = useCallback((el: HTMLTextAreaElement) => {
    const text = el.value;
    const prev = fittedTextRef.current;
    if (prev === text) return;
    fittedTextRef.current = text;
    const mode = keyFit(el, prev, text, boxFit.style.kept());
    if (mode) fitAfterCommit(el, mode, boxFit.rules);
  }, [boxFit]);

  // Report the composed text upward (read-only mirror, see onValueChange), from where the box is written: applyText
  // puts every text in it, resetInput empties it, and there is no third. Never from an effect on `value`: words that
  // come and go in one batch, or go and come back (a send that waited, refused at once), leave `value` as it was
  // drawn, no effect runs, and the owner keeps a text the box does not hold (2026-12-29: "empty", over a note's words).
  // Told in the same batch, an owner that keeps the text also draws with this box, not once more after it.
  // Ref-mirrored: an old handler of this box tells the owner's latest.
  const onValueChangeRef = useRef(onValueChange);
  onValueChangeRef.current = onValueChange;
  const toldRef = useRef<string | null>(null);
  const tellValue = useLeanCallback((body: string, table: RefTable) => {
    const text = composeRefs(body, table);
    if (text === toldRef.current) return;
    toldRef.current = text;
    onValueChangeRef.current?.(text);
  }, []);
  // Words that reach the box from elsewhere (its draft in another box or window, another box's send taking them) are
  // told once the code that brought them is done, as the box then stands. A send brings them before its own handler
  // runs, to every box of the draft and, its last letters not stored yet, to this one too: an owner that hears "empty"
  // clears what goes with the words (words-begun.ts, thread-light-reply.tsx), which that handler still has to read.
  const tellSoon = useLeanCallback(() => { queueMicrotask(() => { if (aliveRef.current) tellValue(valueRef.current, tableRef.current); }); }, []);

  /**
   * The ONE normalizer every text-mutating path goes through: any ref tag in the
   * candidate text becomes an inline token and the table learns what it stands
   * for. Pass `keepRefs: false` for paths that replace the whole composer
   * (switching sessions, a replacing prefill, a restore after a failed send):
   * there the standing table belongs to the text being thrown away. `elsewhere`: the
   * words came to the box, nobody put them in it here (tellSoon).
   */
  const applyText = useCallback((candidate: string, opts?: { keepRefs?: boolean; elsewhere?: boolean }): InlineRefSplit => {
    const split = inlineRefs(candidate, opts?.keepRefs === false ? new Map() : tableRef.current);
    tableRef.current = split.table;
    if (opts?.keepRefs === false) pickedFilesRef.current = new Set(fileRefsIn(split.body));
    valueRef.current = split.body;
    // The whole box replaced by another text: none of it is a dictation's any more.
    if (opts?.keepRefs === false) replaceBox(dictationRef, shownTextRef, split.body, compositionEndRef);
    else followBox(dictationRef, shownTextRef, split.body, null, !!micControlRef.current?.busy?.());
    const el = textareaRef.current;
    if (el && el.value !== split.body) el.value = split.body;
    setValue(split.body);
    if (opts?.elsewhere) tellSoon(); else tellValue(split.body, split.table);
    return split;
  }, []);

  const attachments = useComposerAttachments(fileTarget ?? null);
  // A removed attachment is an edit of the draft: a failed send's words no longer own it.
  const attachmentsUi = useMemo(() => ({
    ...attachments,
    remove: (id: string) => { draftSaveMark(draftKeyRef.current); attachments.remove(id); },
  }), [attachments]);
  const acceptsFiles = !!fileTarget;
  // What the last attach left out (over a limit, not a picture), said under the strip.
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const attachNoticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(attachNoticeTimer.current), []);
  const hasAttachments = attachments.items.length > 0;
  const uploadsBlockSend = attachments.pending > 0 || attachments.failed > 0;
  // Sent while uploads still ran: the message goes by itself once they are all up
  // (a failed one stops it, and the strip says so).
  const [sendWhenReady, setSendWhenReady] = useSetOnChange<false | 'send' | 'interrupt'>(false);
  const sendWhenReadyRef = useRef(sendWhenReady);
  sendWhenReadyRef.current = sendWhenReady;
  // When the person last typed: an auto-send waits for a pause, so a sentence
  // typed on after Enter is not cut in two.
  const lastInputAtRef = useRef(0);
  const [autoSendTick, setAutoSendTick] = useState(0);
  const atAttachLimit = attachments.imageCount >= MAX_IMAGES && (!acceptsFiles || attachments.fileCount >= MAX_FILES);
  const [dragOver, setDragOver] = useState(false);
  // The draft the attachments in the box belong to (they are kept under its key),
  // and whether this box is the one that keeps them (kept-files-keeper.ts).
  const attachmentsKeyRef = useRef<string | null>(draftKey ?? null);
  const keeperRef = useRef(Symbol('composer'));
  const keepsKeyRef = useRef(false);
  const filesBoxRef = useRef<FilesBox | null>(null);
  useEffect(() => () => { releaseKeptKey(attachmentsKeyRef.current, keeperRef.current); }, []);
  /** Brings the draft's attachments to this box from the one that keeps them. A box with some of its own keeps those. */
  const takeFiles = (used: boolean) => {
    const box = filesBoxRef.current;
    if (!box || keepsKeyRef.current || attachmentItemsRef.current.length > 0) return;
    if (takeKeptKey(attachmentsKeyRef.current, box, used)) box.onFree();
  };
  // Set by MicButton: abandons a live recording without delivering text.
  const micControlRef = useRef<MicControl | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // "+" attach menu + send split-button dropdown (Claude-style). Both close on
  // outside click; refs anchor the click-outside test to each group.
  const [plusOpen, setPlusOpen] = useState(false);
  const [drawingOpen, setDrawingOpen] = useSetOnChange<boolean>(false);
  useEffect(() => { setDrawingOpen(false); }, [draftKey, sessionMentionSelfId]);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusPlacement = useMenuPlacement(plusOpen, plusBtnRef, plusMenuRef, {
    align: 'start', preferSide: 'up', edgeOverflow: 'clamp', minHeight: 120,
    onAnchorLost: () => setPlusOpen(false),
  });
  const sendGroupRef = useRef<HTMLDivElement>(null);
  // The "+" button promises only an attachment until the caller adds rows.
  // Caller rows: the few on the "+" menu itself, the rest in its More flyout.
  const menuActions = (plusMenuActions ?? []).filter((a) => a.level === 'menu');
  const moreActions = (plusMenuActions ?? []).filter((a) => a.level !== 'menu');
  const hasCallerRows = !!plusMenuActions?.length || !!plusMenuToggles?.length || !!addMenuControls?.ids.length || !!plusMenuChoices?.length;
  const plusLabel = plusButtonLabel(hasCallerRows);
  // Session control rows of the "+" menu: Reply style, plus Note and btw while a
  // tight controls row has folded their direct buttons in. Read on render, as the
  // rows' labels are: the menu renders afresh each time it opens.
  // None while the controls row is not mounted (it crashed and shows its own error): its
  // rows would have no label and nothing to press.
  const addMenuRowIds = !addMenuControls?.handleRef.current ? [] : addMenuControls.ids.filter((id) =>
    (id !== 'note' && id !== 'btw') || !!addMenuControls.handleRef.current?.folded(id));
  // Open, the menu draws again when the controls row says something else: that row draws without this box.
  const [, drawMenu] = useState(0);
  const controlsSay = () => addMenuControls?.ids.map((id) => `${addMenuControls.handleRef.current?.state(id)} ${addMenuControls.handleRef.current?.folded(id)}`).join('\n');
  const menuDrawnFor = plusOpen ? controlsSay() : undefined;

  // Draft persistence: debounce save to localStorage
  const draftTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // As committed: a key typed between a dropped draw of another session and its commit is the old session's.
  const draftKeyRef = useCommittedRef(draftKey);
  // The save the debounce still owes, under the key it was typed for: written at
  // once when the composer unmounts or moves to another key, so the last
  // keystrokes before either are never dropped.
  const pendingDraftRef = useRef<{ key: string; text: string; mark: number } | null>(null);
  // The mark of the words last typed here: a reload flush tells words typed
  // after a send from a copy of the sent ones.
  const typedMarkRef = useRef(0);
  /** The words this box last knew stored under its key ('' once it is emptied): gone from there, another window took them (drafts.ts saveBoxWords). */
  const keptWordsRef = useRef(loadedRef.current);
  const flushDraft = useCallback(() => {
    clearTimeout(draftTimerRef.current);
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    // The owner discarded the draft after these words were typed, or they were
    // sent since (utils/drafts.ts).
    if (!pending || discardedSince(pending.key, pending.mark) || isSentDraftCopy(pending.key, pending.text, pending.mark)) return;
    try {
      // Words typed here: their revision was taken as they were typed (own). The same words already
      // stored are no write (it would restamp the draft).
      saveBoxWords(pending.key, pending.text, keptWordsRef.current);
      keptWordsRef.current = pending.text;
      noteDraftWrite();
    } catch { /* quota exceeded or unavailable */ }
  }, []);

  const keptOnReloadRef = useRef(draftKeptOnReload);
  keptOnReloadRef.current = draftKeptOnReload;
  // A reload or an app restart first asks every composer to save its text now
  // (utils/unsaved-work.ts). One whose text is in storage afterwards comes back
  // on the next mount, so it does not hold the restart back.
  useEffect(() => {
    const onFlush = (e: Event) => {
      const el = textareaRef.current;
      const key = draftKeyRef.current;
      const detail = (e as CustomEvent<DraftFlushDetail>).detail;
      if (!el || !key || !detail?.claims || !keptOnReloadRef.current) return;
      flushDraft();
      // A popout window is not reopened after it goes away, so its own key is not read again.
      if (detail.scope === 'leave' && window.location.pathname === '/popout') return;
      try {
        const text = composeDraft(el.value, tableRef.current);
        if (!text.trim() || isSentDraftCopy(key, text, typedMarkRef.current)) return;
        if (readDraft(key) !== text) { saveBoxWords(key, text, keptWordsRef.current); keptWordsRef.current = text; noteDraftWrite(); }
        // A write storage refused (quota) is no claim: the text still counts as unsaved.
        if (readDraft(key) !== text) return;
        detail.claims.push({ element: el, key, text });
      } catch { /* not saved: the text still counts as unsaved */ }
    };
    window.addEventListener(DRAFT_FLUSH_EVENT, onFlush);
    return () => window.removeEventListener(DRAFT_FLUSH_EVENT, onFlush);
  }, [flushDraft]);

  // The box turns to another draft in the commit that gives it the key: a key pressed next is typed into the new
  // draft's own words. Done after the paint, it was typed onto the old words and saved over the new session's.
  // The mount is handled by the useState initializer above, unless a draft comes along (followed-draft.ts).
  const turnedToRef = useRef(draftKey);
  /** The key whose pictures come along, for the effect below. */
  const picturesFromRef = useRef<string | undefined>(undefined);
  /** Goes up when this box's session takes over another's while it is open here already (a new session opened beside the old one). */
  const [arrival, setArrival] = useState(0);
  useLayoutEffect(() => (draftKey ? onDraftFollowed(draftKey, () => setArrival((n) => n + 1)) : undefined), [draftKey]);
  useLayoutEffect(() => {
    // Write the previous key's pending save now, under that key, before the new
    // key's draft is restored (a timer left to fire later used to write the old
    // text under the new key, and cancelling it lost the last keystrokes).
    flushDraft();
    const { followed, pictures, keys } = takeFollowedDraft(draftKey);
    picturesFromRef.current = pictures;
    const beforeEnd = keys?.beforeEnd ?? 0;
    const turned = turnedToRef.current !== draftKey;
    turnedToRef.current = draftKey;
    if (draftKey && (turned || followed)) {
      try {
        const saved = shownDraft(draftKey);
        loadedRef.current = saved;
        keptWordsRef.current = saved;
        // The new session's draft owns its own chips, so drop the previous one's.
        if (turned || saved !== composeDraft(valueRef.current, tableRef.current)) applyText(saved, { keepRefs: false });
        // Resize textarea to fit restored content
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (el && saved) {
            fitTextarea(el);
          }
        });
      } catch { /* localStorage unavailable */ }
    }
    if (!keys) return;
    // The caret too, where it was in the words, so what he types next lands in this box; never taken from where he put it since.
    const caret = () => {
      const el = textareaRef.current;
      if (!el || !keys.free()) return true;
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) return false;
      const at = Math.max(0, el.value.length - beforeEnd);
      if (el.selectionEnd !== at) el.setSelectionRange(at, at);
      return true;
    };
    // A box that cannot take it yet (its host draws it in this same commit, a frame is late on a busy machine) takes it
    // once it can: given up after one frame, all he typed from then on went nowhere.
    const until = Date.now() + 1_000;
    const give = () => { if (caret() || Date.now() >= until) keys.end(); else requestAnimationFrame(give); };
    give();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, arrival]);

  useEffect(() => {
    const followed = picturesFromRef.current;
    picturesFromRef.current = undefined;
    // The attachments go with the draft they were attached under: the previous
    // key keeps its own, and this key's come back (a reload, another session).
    if (acceptsFiles) {
      const prev = attachmentsKeyRef.current;
      const turned = prev !== (draftKey ?? null);
      if (turned) {
        if (prev && keepsKeyRef.current) writeKeptAttachments(prev, savedAttachments(attachments.items));
        releaseKeptKey(prev, keeperRef.current);
        attachments.clear();
      }
      attachmentsKeyRef.current = draftKey ?? null;
      const along = followed ? notSending(followed, readKeptAttachments(followed)) : [];
      if (along.length > 0) {
        const there = readKeptAttachments(draftKey);
        const both = [...there, ...along.filter((a) => !there.some((t) => t.id === a.id))];
        writeKeptAttachments(draftKey, both);
        // No room for them there: they stay where they are.
        if (readKeptAttachments(draftKey).length === both.length) writeKeptAttachments(followed, []);
      }
      // Open on this key all along: the box keeps its own and takes those that came.
      if (!turned && filesBoxRef.current) {
        if (along.length > 0 && keepsKeyRef.current) bringAttachmentsBack(attachments, along);
        return;
      }
      const bringBack = () => {
        const back = notSending(draftKey, readKeptAttachments(draftKey));
        if (back.length === 0) return;
        bringAttachmentsBack(attachments, back);
      };
      const box: FilesBox = {
        id: keeperRef.current,
        onFree: () => {
          // A box with some of its own keeps those in the box only.
          if (attachmentsKeyRef.current !== draftKey || attachmentItemsRef.current.length > 0) return;
          keepsKeyRef.current = claimKeptKey(draftKey, box);
          if (keepsKeyRef.current) bringBack();
        },
        empty: () => attachmentItemsRef.current.length === 0,
        give: (used) => {
          // Not from under his caret, nor what he sent already, nor one still on its way up: the store has no whole copy of it.
          if (!used && containerRef.current?.contains(document.activeElement)) return false;
          if (sendingAttachmentsRef.current || sendWhenReadyRef.current) return false;
          if (attachmentItemsRef.current.some((a) => a.status !== 'done')) return 'later';
          keepsKeyRef.current = false;
          attachments.clear();
          return true;
        },
      };
      filesBoxRef.current = box;
      keepsKeyRef.current = claimKeptKey(draftKey, box);
      if (keepsKeyRef.current) bringBack();
      else takeFiles(false);
    }
  }, [draftKey, arrival]);

  // Every change of the box's attachments is kept under its draft (the first run
  // is the mount, before the kept ones are back).
  const keepArmedRef = useRef(false);
  // The attachments of a send not yet confirmed stay kept under its draft, as
  // its words do, so a reload during the send still finds them.
  const sendingAttachmentsRef = useRef<{ key: string; items: ComposerAttachment[] } | null>(null);
  const attachmentItemsRef = useRef(attachments.items);
  attachmentItemsRef.current = attachments.items;
  useEffect(() => {
    if (!acceptsFiles) return;
    if (!keepArmedRef.current) { keepArmedRef.current = true; return; }
    if (!keepsKeyRef.current) return;
    const key = attachmentsKeyRef.current;
    const now = savedAttachments(attachments.items);
    const sending = sendingAttachmentsRef.current;
    if (now.length === 0 && sending && sending.key === key) return;
    writeKeptAttachments(key, now);
    if (attachments.items.every((a) => a.status === 'done')) offerKept(key, keeperRef.current);
  }, [attachments.items, acceptsFiles]);

  // Typed in another window or on another device (utils/drafts.ts): shown here
  // while this box is not being typed in.
  useEffect(() => {
    if (!draftKey) return;
    // The store changed between the box's read and this subscription (a send settled while the
    // box mounted in place of the one that sent it): an untouched box shows what it holds now.
    const now = shownDraft(draftKey);
    const shown = composeDraft(valueRef.current, tableRef.current);
    if (!pendingDraftRef.current && shown === loadedRef.current && now !== shown) { loadedRef.current = now; keptWordsRef.current = now; applyText(now, { keepRefs: false, elsewhere: true }); }
    let stored = shownDraft(draftKey);
    return subscribeDraft(draftKey, (remote) => {
      const before = stored, holds = composeDraft(valueRef.current, tableRef.current);
      stored = remote;
      if (pendingDraftRef.current || document.activeElement === textareaRef.current) return;
      keptWordsRef.current = remote;
      // Another window took words out of the draft (takeFromDraft) while this box holds other ones he typed here: they stay in it.
      if (remote === holds || (remote && remote.length < before.length && holds !== before)) return;
      applyText(remote, { keepRefs: false, elsewhere: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // A send from any box of this draft settled (drafts.ts onDraftSendNews); the sender settles itself.
  useEffect(() => onDraftSendNews((n) => {
    if (n.from === keeperRef.current || n.key !== draftKeyRef.current) return;
    const shown = composeDraft(valueRef.current, tableRef.current);
    if (n.kind === 'holds') return holdsWords(shown, n.text);
    if (n.kind === 'gone') {
      // What another page wrote since is not in this box while the caret is (above): only words typed here and not stored yet
      // are written from it. The store itself loses the words by takeFromDraft, and with them alone in it the box shows the rest.
      const typing = !!pendingDraftRef.current, left = withoutWords(shown, n.text);
      if (left !== shown) {
        applyText(left.trim() || typing ? left : withoutWords(shownDraft(n.key), n.text), { keepRefs: false, elsewhere: true });
        if (typing) { saveDraft(left); flushDraft(); }
      }
      const gone = new Set(n.files), kept = keepsKeyRef.current && gone.size ? readKeptAttachments(n.key) : [];
      for (const id of gone) attachments.remove(id);
      if (kept.length) attachments.restore(kept.filter((a) => !gone.has(a.id)));
      if (left === shown) return;
      requestAnimationFrame(() => { if (textareaRef.current) fitTextarea(textareaRef.current); });
      return;
    }
    // A Retry of restored words (drafts.ts settleRetriedDraft) settles them whatever this box owes.
    const retry = n.since === Number.POSITIVE_INFINITY;
    // Typed in since the send: the box holds the person's own words, which stay (a refused send
    // with no row of its own still goes in front of them: `held`).
    const own = !!pendingDraftRef.current || typedMarkRef.current > n.since;
    if (!retry && !(n.kind === 'back' && n.held !== undefined) && own) return;
    if (n.kind !== 'back') {
      // Begun, accepted (or a Retry of restored words): a box still showing them empties, focused or not.
      if (shown.trim() !== n.text.trim()) return;
      clearTimeout(draftTimerRef.current);
      pendingDraftRef.current = null;
      applyText('', { keepRefs: false, elsewhere: true });
      if (retry) attachments.clear();
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      return;
    }
    // Refused: the words are the draft again, in front of what this box holds (its own words, or
    // the stored draft for a box that only showed it), never over them; shown AND stored at once,
    // whatever the box held (a box emptied during the send, or holding only a picked file, too).
    const held = n.held !== undefined && !(own && shown.trim()) ? n.held : shown;
    const next = refusedInFront(n.text, held);
    if (next !== shown) applyText(next, { keepRefs: false, elsewhere: true });
    if (readDraft(n.key) !== next) { saveDraft(next); flushDraft(); }
    // The box that keeps the draft's attachments takes back the ones the send carried.
    if (keepsKeyRef.current) attachments.restore(readKeptAttachments(n.key));
    requestAnimationFrame(() => { if (textareaRef.current) fitTextarea(textareaRef.current); });
    return true;
    // saveDraft is declared below (stable, read when the news comes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [applyText, attachments.clear, attachments.remove, attachments.restore, flushDraft]);

  // A box mounted in place of the one the person was typing in takes the caret back
  // (utils/composer-caret-keep.ts), so the keys after a re-mount are not typed onto the page.
  useLayoutEffect(() => { const box = textareaRef.current; caretBackOnMount(box); cursorBack(box); return () => caretGoesWith(box); }, []);

  // Unmount, or the page going right after a key: the pending save is written now, not dropped with its timer.
  // In the commit that takes the box away, before a box that comes in its place reads the draft.
  useLayoutEffect(() => {
    const off = onPageGoing(flushDraft);
    return () => { off(); flushDraft(); };
  }, [flushDraft]);

  // External prefill (e.g. "Create by chat" agent-builder template): replace the
  // input value + focus + cursor-to-end, but DON'T send — the user reviews/edits
  // (fills in purpose/name) and presses Send themselves. Keyed on the nonce so the
  // parent can re-apply the same text; nonce 0/undefined = no-op (initial mount).
  // Each prefill is applied once: an effect React runs again (a reconnected subtree) must not
  // put the same block in twice.
  const prefillApplied = useRef(0);
  const prefillCaret = useRef<((el: HTMLTextAreaElement | HTMLInputElement) => void) | null>(null);
  useEffect(() => {
    if (!prefillNonce || !prefillText || prefillApplied.current === prefillNonce) return;
    prefillApplied.current = prefillNonce;
    // Where the block lands is placePrefill's rule (prefill-place.ts). Read through
    // the ref, not `value` — this effect is keyed on the nonce.
    const placed = placePrefill(prefillMode, valueRef.current, prefillText);
    const next = placed.text;
    // A prefill often IS a reference ("Quote in session" appends a `<task-ref/>`),
    // so it lands as an inline `@[label]` token. 'replace' throws the typed text
    // away, and its reference table with it.
    const split = applyText(next, { keepRefs: prefillMode !== 'replace' });
    const composed = composeDraft(split.body, split.table);
    // Persist immediately (don't rely on the later-declared debounced saveDraft),
    // and drop a save still owed for the text this replaces: written later, it
    // would put the old text back in storage.
    clearTimeout(draftTimerRef.current);
    pendingDraftRef.current = null;
    // Not typed: a new revision of the draft (drafts.ts writeDraft), shown even if it equals a send's words.
    if (draftKeyRef.current) { writeDraft(draftKeyRef.current, composed); keptWordsRef.current = composed; }
    // Focus + caret-to-end, RETRIED until the box is actually focusable. A
    // hidden textarea (`display:none` — e.g. the session's chat column is
    // collapsed) silently swallows focus(), so the caret stayed on <body> and
    // everything the user typed next was lost. The caller reveals the composer
    // in the same state batch; these retries cover the frames where a parent
    // animates/mounts it slightly later.
    const placeCaret = (el: HTMLTextAreaElement | HTMLInputElement) => {
      // End of the text for an append or a stacked quote (the block landed at the
      // end); end of the injected block otherwise, measured in
      // its inline form because a tag shrinks to its token.
      const caret = placed.caret === 'end'
        ? split.body.length
        : Math.min(inlineRefs(prefillText, split.table).body.length, split.body.length);
      el.setSelectionRange(caret, caret);
      fitTextarea(el as HTMLTextAreaElement);
    };
    prefillCaret.current = placeCaret;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillNonce]);
  useEffect(() => {
    // Each once, whatever remounts this box: one he removed or sent since never comes back.
    const fresh = (attachmentsBack ?? []).filter((a) => !attachmentsTakenBack.has(a));
    for (const a of fresh) attachmentsTakenBack.add(a);
    // Of two boxes of one draft, the one that keeps its attachments takes them, as after a refused send.
    if (fresh.length > 0 && (keepsKeyRef.current || !acceptsFiles)) bringAttachmentsBack(attachments, fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachmentsBack]);
  // Its caret, after the text above (declared after it, so it runs after it in the same commit).
  // A competing focus handler that wins a frame is retried too (focusWhenShown checks activeElement).
  useFocusRequest(prefillNonce && prefillText ? prefillNonce : 0, () => textareaRef.current, (el) => prefillCaret.current?.(el));

  // Focus-only request (thread anchor, a keyboard jump to the column): same retry loop as the
  // prefill above — a hidden textarea swallows focus() silently, and the caller reveals the
  // column in the same state batch — but the draft is never touched. Coming back to a box the
  // person already typed in keeps its caret where they left it (a textarea keeps its selection
  // while blurred); a first visit puts it at the END of whatever is already there.
  const caretLeft = useRef(false);
  useFocusRequest(focusNonce, () => textareaRef.current, (el) => {
    if (!caretLeft.current) el.setSelectionRange(el.value.length, el.value.length);
  });

  useOverlayLayer({
    open: plusOpen, refs: [plusMenuRef, plusBtnRef],
    exemptSelectors: ['.chat-plus-more-flyout'], passOutsideClick: true,
    onClose: (reason) => {
      setPlusOpen(false);
      if (reason === 'escape') textareaRef.current?.focus({ preventScroll: true });
    },
  });
  // The send split's menu: the family's placement (above the whole composer, never over the draft:
  // 2026-11-22 audit) and the one close (Escape, or a press outside, which goes through).
  const sendMenuRef = useRef<HTMLDivElement>(null);
  const sendPlacement = useMenuPlacement(sendMenuOpen, sendGroupRef, sendMenuRef, {
    align: 'right', preferSide: 'up', minHeight: 80,
    onAnchorLost: () => setSendMenuOpen(false),
  });
  useOverlayLayer({
    passOutsideClick: true,
    open: sendMenuOpen,
    refs: [sendMenuRef, sendGroupRef],
    onClose: (reason) => {
      setSendMenuOpen(false);
      if (reason === 'escape') textareaRef.current?.focus({ preventScroll: true });
    },
  });

  const queueFull = isStreaming && (queueCount ?? 0) >= MAX_QUEUE_SIZE;

  // Queue dismiss state: user can close the indicator, re-appears when new messages are queued
  const [queueDismissed, setQueueDismissed] = useState(false);
  const prevQueueCount = useRef(0);
  useEffect(() => {
    const current = queueCount ?? 0;
    const prev = prevQueueCount.current;
    prevQueueCount.current = current;
    // Only re-surface when queue goes from empty→non-empty, not on every increment — otherwise dismiss-while-streaming is impossible
    if (prev === 0 && current > 0) {
      setQueueDismissed(false);
    }
  }, [queueCount]);

  const showQueue = isStreaming && (queueCount ?? 0) > 0 && !queueDismissed;

  const isSessionMode = !!(sessionCommands && searchSessionCommands);
  // The schedule shortcut, where no "Add a trigger…" row stands in for it (no task).
  const scheduleRow = !!isSessionMode && !plusMenuActions?.some((a) => a.id === 'trigger');

  // Slash command state
  // Closed again at every key: a set of what is held would run the composer once more at a later draw (useSetOnChange).
  const [paletteOpen, setPaletteOpen] = useSetOnChange<boolean>(false);
  const skillsOnlyRef = useRef(false);
  const [paletteResults, setPaletteResults] = useSetOnChange<PaletteItem[]>(NO_RESULTS);
  const [selectedIndex, selectedNow, setSelectedIndex] = useHeldState(0);
  const [refreshing, setRefreshing] = useSetOnChange<boolean>(false);

  // Active "/command" token span: [slashIndexRef, slashEndRef) brackets the "/query"
  // in `value` (same pattern as the "@" mention refs below) so selection splices the
  // command in place — the palette opens mid-message too, not only when the whole
  // input starts with "/".
  const slashIndexRef = useRef<number>(-1);
  const slashEndRef = useRef<number>(-1);
  // "/" the user dismissed with Esc — handleChange won't reopen the palette for that
  // same "/" (only a different "/" or edited text reopens).
  const slashDismissedAtRef = useRef<number>(-1);

  // Re-scan session commands (remote skill list), keeping the palette open. The
  // spinner is cleared (and the open palette reflows) by the sessionCommands effect
  // below when the new list lands; a ceiling guards against a fetch that errors out.
  const handleRefreshCommands = useCallback(() => {
    if (!onRefreshSessionCommands) return;
    setRefreshing(true);
    onRefreshSessionCommands();
    window.setTimeout(() => setRefreshing(false), 8000);
  }, [onRefreshSessionCommands]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Drawn again with the text it was left with: it starts at the height it was left at (keptBox, made
    // with the box), with no read. Once the frame has laid the page out (kept-fit.ts checkKept), where
    // reads cost little, its width and room are read (keptBoxFit: at its width with its text whole,
    // or at its max and scrolling while that is still the max, the height stands; else it is fitted
    // on the next frame, as a width change is), never inside that delivery, where a box that grows
    // moves the transcript pinned above it in a frame whose scroll WebKit keeps. Fitted after this
    // commit, its read laid out the whole page the commit drew (2026-12-12, WebKit: each composer of
    // the Org page, every visit). A box drawn the first time, or with other text, fits after its
    // commit as before. Called off before that check (a key typed before the frame, StrictMode's
    // second run), the box is fitted as one drawn the first time: grown only from its kept height, a
    // box kept narrower stayed too tall.
    const was = draftKey ? boxKeeper.was : undefined;
    if (boxKeeper.takeKeptStart() && was && was.drawnAs === el.value) {
      fittedTextRef.current = el.value;
      let checked = false;
      const stop = boxKeeper.checkKept(() => {
        checked = true;
        if (!el.isConnected) return;
        const now = { width: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, max: maxHeightOf(el) };
        const mode = keptBoxFit({ ...was.shape, width: was.width }, now);
        if (mode) fitNextFrame(el, mode);
      });
      return () => {
        stop();
        if (!checked) fittedTextRef.current = null;
      };
    }
    fitForText(el);
  }, [value, fitForText, draftKey, boxKeeper]);
  // Kept as it goes: the height and overflow its last fit wrote, read off its own style, and the width
  // its observer last saw (no layout). A box never measured (no width), fitted with no room, or with a
  // fit still to run (its height is not yet the one for that width) keeps nothing.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    return () => {
      const height = el?.style.height ?? '';
      const width = boxWidthRef.current;
      if (!el || !draftKeyRef.current || !height.endsWith('px') || !(parseFloat(height) > 0) || !(width > 0) || fitAsked(el)) return;
      const shape = { height, overflowY: el.style.overflowY };
      boxKeeper.keep(`${height}\u0001${shape.overflowY}\u0001${width}\u0001${el.value}`, () => ({ shape, drawnAs: el.value, width }));
    };
  }, [boxKeeper]);

  // The text the box opens with is told once it stands; every later one is told as it is written.
  useEffect(() => { tellValue(valueRef.current, tableRef.current); }, []);

  // Re-fit when the textarea's WIDTH changes (panel resize / composer overlay
  // reflow re-wraps lines). Width-guarded so our own height writes don't loop.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // The width it is drawn at is read once the frame has laid the page out (after-layout.ts), or
    // by the observer's first delivery if that comes first, not here: this effect can run before the
    // frame, and its read laid out the whole page the commit drew (2026-12-12, WebKit). -1: not read yet.
    let live = true;
    let lastWidth = -1;
    // Fitted on the next frame, never inside the observer's callback: the new height
    // there would leave the observer's notifications undelivered (a page error in WebKit).
    // That frame fits every box whose width moved together (a column opening narrows them all).
    // Narrower is judged against the width of the last fit, not the last observed one: a
    // wider-then-narrower run inside one frame that ends wider must still shrink.
    let fittedWidth = -1;
    const drawnAt = (width: number) => { lastWidth = width; fittedWidth = width; boxWidthRef.current = width; };
    afterLayout(() => { if (live && lastWidth < 0) drawnAt(el.clientWidth); });
    const modeNow = (): 'fit' | 'grow' => {
      const now = el.clientWidth;
      const mode = now < fittedWidth ? 'grow' : 'fit';
      fittedWidth = now;
      return mode;
    };
    const ro = new ResizeObserver(() => {
      const width = el.clientWidth;
      if (lastWidth < 0) { drawnAt(width); return; }
      if (width === lastWidth) return;
      lastWidth = width;
      boxWidthRef.current = width;
      fitNextFrame(el, modeNow);
    });
    ro.observe(el);
    // Only this observer's own ask goes with it: the commit's fit of the text stays, as StrictMode
    // runs this cleanup on a box that stays (a box that left the page is skipped at the fit).
    return () => { live = false; ro.disconnect(); dropFitNextFrame(el); };
  }, []);

  // Ref mirror for palette state — guarantees handleKeyDown always reads latest values
  // even if React hasn't flushed the re-render from onChange before the next keydown fires
  const paletteRef = useRef({ open: false, results: [] as PaletteItem[], selectedIndex: 0 });
  useLayoutEffect(() => {
    paletteRef.current = { open: paletteOpen, results: paletteResults, selectedIndex };
  }, [paletteOpen, paletteResults, selectedIndex]);

  // Every OPEN of the session palette tells the list owner, which revalidates a
  // stale or degraded list in the background (the reflow effect below then
  // re-renders the open palette when the better list lands). Ref-mirrored so a
  // fresh arrow from the parent can't fire this on its own.
  const onPaletteOpenRef = useRef(onSessionCommandsPaletteOpen);
  onPaletteOpenRef.current = onSessionCommandsPaletteOpen;
  useEffect(() => {
    if (paletteOpen && isSessionMode) onPaletteOpenRef.current?.();
  }, [paletteOpen, isSessionMode]);

  // Session-mode palette rows for a "/query": the session's commands plus the
  // composer's own control commands, injected only where a handler exists to run
  // them (a draft composer has none; inserting "/model " as text there is noise).
  // The CLI advertises its own `/model` too; the control wins (it opens the picker
  // instead of sending text) and the CLI row is dropped so the name isn't listed
  // twice. ONE function for both the typing path and the list-refresh reflow —
  // they used to differ, and a refresh landing on an open palette silently
  // dropped the control row.
  const sessionPaletteResults = useCallback((query: string, onlySkills = skillsOnlyRef.current): PaletteItem[] => {
    const results: PaletteItem[] = searchSessionCommands ? searchSessionCommands(query) : [];
    if (onlySkills) return results.filter((item) => item.kind === 'skill');
    if (onControlCommand && 'model'.startsWith(query.toLowerCase())) {
      return [
        { name: 'model', description: 'Switch model', source: 'control' },
        ...results.filter((r) => r.name !== 'model'),
      ];
    }
    return results;
  }, [searchSessionCommands, onControlCommand]);

  // When a NEW sessionCommands list lands — the initial fetch, a cwd/host change,
  // or a manual refresh — reflow (or OPEN) the palette against the live "/" span.
  // Deliberately NOT gated on the palette already being open: a "/" typed before
  // the list arrived produced zero results and no palette, and without this it
  // stayed closed until the next keystroke. The draft composer hits that window
  // every time (its list starts fetching at mount, caret already in the box); a
  // session composer hits it on a cold cache.
  useEffect(() => {
    setRefreshing(false);
    if (!isSessionMode) return;
    const cur = liveText();
    const caret = textareaRef.current?.selectionStart ?? cur.length;
    const s = detectSlashCommand(cur, caret);
    if (!s || s.slashIndex === slashDismissedAtRef.current) return;
    slashIndexRef.current = s.slashIndex;
    slashEndRef.current = caret;
    const results = sessionPaletteResults(s.query);
    const open = results.length > 0;
    setPaletteResults(results);
    setPaletteOpen(open);
    setSelectedIndex(0);
    paletteRef.current = { open, results, selectedIndex: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionCommands]);

  // "@" mention state — ONE unified palette (Tasks + Files groups; see
  // MentionPalette) plus the legacy "@?" recents popup.
  // mentionAtIndexRef / mentionEndRef bracket the "@query" span in `value` so
  // selection can splice without relying on the live caret (unreliable for
  // mouse-driven picks). routeMention decides the surface + leading half per
  // keystroke.
  const mentionEnabled = !!mentionCwd;
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionKind, setMentionKind] = useState<'palette' | 'recents'>('palette');
  const [mentionOrder, setMentionOrder] = useState<'entities-first' | 'files-first'>('entities-first');
  const mentionAtIndexRef = useRef<number>(-1);
  const mentionEndRef = useRef<number>(-1);
  // Index of an "@" the user dismissed with Esc — handleChange won't auto-reopen
  // the popup for that same "@" (only a different "@" or edited text reopens).
  const mentionDismissedAtRef = useRef<number>(-1);
  // "+"-menu "Reference a file" wants the FILES group to lead even for a
  // line-start "@"; recorded per @ index, cleared when that "@" goes away.
  const mentionPopupRef = useRef<FileMentionHandle>(null); // "@?" recents popup
  const mentionPaletteRef = useRef<MentionPaletteHandle>(null); // unified palette
  // Ref mirrors so handleKeyDown reads latest state without stale closure.
  // The last key switched the palette's source tab: ←/→ keep switching tabs.
  const mentionTabSwitchedRef = useRef(false);
  const mentionOpenRef = useRef(false);
  // The popovers above the composer stop at the window's top (hooks/useRoomAbove.ts).
  useRoomAbove(containerRef, paletteOpen || mentionOpen);
  mentionOpenRef.current = mentionOpen;
  const mentionKindRef = useRef<'palette' | 'recents'>('palette');
  mentionKindRef.current = mentionKind;

  const closeMention = useCallback(() => {
    setMentionOpen(false);
    setMentionQuery('');
    mentionAtIndexRef.current = -1;
    mentionEndRef.current = -1;
    mentionOpenRef.current = false;
  }, []);

  // Esc-dismiss: remember this "@" so handleChange doesn't instantly reopen it.
  const dismissMention = useCallback(() => {
    mentionDismissedAtRef.current = mentionAtIndexRef.current;
    closeMention();
  }, [closeMention]);

  const processFiles = useCallback((files: FileList | File[]) => {
    // The reads and uploads start here, never inside a state updater: React may
    // run an updater twice, and a read started there attached every picture twice.
    // A picked file is an edit of the draft: a failed send's words no longer own it.
    if (Array.from(files).length) draftSaveMark(draftKeyRef.current);
    return attachments.add(files).then((notice) => {
      clearTimeout(attachNoticeTimer.current);
      setAttachNotice(notice);
      if (notice) attachNoticeTimer.current = setTimeout(() => setAttachNotice(null), 8000);
      return notice;
    });
  }, [attachments.add]);

  const saveDraft = useCallback((text: string, restoredMark?: number) => {
    clearTimeout(draftTimerRef.current);
    // The key it is typed under now: a key change before the timer fires flushes it there.
    const key = draftKeyRef.current;
    const mark = restoredMark || draftSaveMark(key);
    typedMarkRef.current = mark;
    pendingDraftRef.current = key ? { key, text, mark } : null;
    if (!key) return;
    // An emptied box is written at once: its draft is gone before the window can close.
    draftTimerRef.current = setTimeout(flushDraft, text ? 300 : 0);
  }, [flushDraft]);

  /** Persist the draft in its composed form (tags in place of the tokens): ONE
   *  key, and it comes back as the same tokens on the next mount. */
  const saveComposed = useCallback((body: string, table: RefTable = tableRef.current) => {
    saveDraft(composeDraft(body, table));
  }, [saveDraft]);

  const clearDraft = useCallback(() => {
    clearTimeout(draftTimerRef.current);
    pendingDraftRef.current = null;
    const key = draftKeyRef.current;
    if (!key) return;
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }, []);

  /** A send of `text` under `sentKey` (marked `mark`) was accepted: that key's draft goes, and only
   *  that key's, unless it changed since (drafts.ts settleSentDraft): the box may have moved to
   *  another question or session during the send (its words stay), or the user may have typed the
   *  next message under the same key, here or in another box of it (that save owns the key then).
   *  Every other box of the key still showing the sent words empties (its send news). */
  const clearSentDraft = useCallback((sentKey: string | null | undefined, text: string, mark: number) => {
    if (!sentKey) return;
    if (aliveRef.current && sentKey === draftKeyRef.current && !composeRefs(valueRef.current, tableRef.current).trim()) {
      clearTimeout(draftTimerRef.current);
      pendingDraftRef.current = null;
    }
    settleSentDraft(sentKey, text, mark, keeperRef.current);
  }, []);

  // Clear the input UI. By default the persisted draft is cleared too, but callers
  // that send asynchronously pass keepDraft=true so the draft survives until the
  // send is confirmed successful (otherwise a failed send loses the user's text), and
  // tell the owner the box is empty themselves, once the send's handler has run.
  const resetInput = (keepDraft = false) => {
    setValue('');
    valueRef.current = '';
    replaceBox(dictationRef, shownTextRef, '', compositionEndRef);
    if (textareaRef.current) textareaRef.current.value = '';
    tableRef.current = new Map();
    pickedFilesRef.current = new Set();
    keptWordsRef.current = '';
    attachments.clear();
    setAttachNotice(null);
    closePalette();
    closeMention();
    // Clear the "/" span + Esc-dismissal memory — a new message starts fresh
    // (otherwise a dismissed "/" at index 0 would suppress the next palette).
    slashIndexRef.current = -1;
    slashEndRef.current = -1;
    slashDismissedAtRef.current = -1;
    if (!keepDraft) { clearDraft(); forgetDictatedTakes(draftKeyRef.current); }
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    if (!keepDraft) tellValue('', tableRef.current);
  };

  // Restore the input box to the given text + images after a failed send, and make
  // sure the draft is persisted so a page refresh still recovers it. This is the
  // hard guarantee: the user's input must never silently disappear.
  const restoreInput = (text: string, sent: ComposerAttachment[], restoredMark?: number, held?: string) => {
    // Words typed for the next message while this one was on its way stay: the
    // failed words go back in front of them, never over them (in this box, or in
    // another box of the key, `held`: the stored draft as the refusal came).
    const typed = composeDraft(valueRef.current, tableRef.current);
    const kept = typed.trim() ? typed : (held ?? '');
    if (kept.trim()) {
      text = refusedInFront(text, kept);
      clearTimeout(attachNoticeTimer.current);
      setAttachNotice('The last message did not send: its words and attachments are back in the box');
      attachNoticeTimer.current = setTimeout(() => setAttachNotice(null), 8000);
    }
    // `text` is the composed message that failed to send, so its tags go back to
    // being tokens. The box was reset on dispatch, hence keepRefs: false.
    const split = applyText(text, { keepRefs: false });
    attachments.restore(sent);
    saveDraft(text, restoredMark);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        fitTextarea(el);
        // The words come back without taking the caret from a field he went on to type in while they
        // were on their way (2026-12-15: a chat card's refused Reply took it from another card's field).
        if (!typingOutside(containerRef.current)) {
          el.focus();
          el.setSelectionRange(split.body.length, split.body.length);
        }
      }
    });
  };

  // Fire a send callback, then settle the draft based on the outcome. A callback
  // that resolves to `false` (RPC rejected) restores the input; anything else
  // (success, or a void return) clears the draft.
  const dispatchSend = (
    cb: (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => void | Promise<boolean>,
    text: string,
    sent: ComposerAttachment[],
    /** The box's own words as the person typed them (a pill as its `@[label]` token). */
    boxText: string,
    /** 'save': the words are put aside (Save for later), not sent: ↑ recall does not offer them. */
    kind: 'send' | 'save' = 'send',
  ) => {
    if (kind === 'send') sentFrom(textareaRef.current);
    const imgs = sentImages(sent);
    // The files go as words: the header naming where each one was saved.
    const message = withAttachmentText(text, sent);
    recallRef.current = null;
    setRecallShown(null);
    // Recall offers it once the send is accepted (a refused one comes back to the box).
    const recallKey = promptRecallKey;
    // Optimistically clear the box for snappy feel, but keep the draft until we know
    // the send was accepted server-side.
    // The key the words were typed under: the box may show another one by the
    // time the send settles.
    const sentKey = draftKeyRef.current;
    // The recordings dictated into this draft whose words go now, with the box's own text (not the
    // message Walnut builds from it): the send carries them (origin).
    const dictation = claimDictation(sentKey, boxText);
    const accepted = () => { if (recallKey && kind === 'send') noteSentPrompt(recallKey, text); dictation.settle(); };
    // The words being sent are the draft until the send settles (a reload now
    // keeps them), written at once: the save the debounce still owes would fire
    // during the send and put them back in the emptied box (2026-10-30).
    clearTimeout(draftTimerRef.current);
    pendingDraftRef.current = null;
    let sentMark = 0;
    if (sentKey) {
      // Marked first: the write below tells every other box of the key, which shows no sent words.
      sentMark = markDraftSent(sentKey, text);
      // The send's own write of the words it takes: no new revision (drafts.ts writeDraft).
      if (text.trim() && readDraft(sentKey) !== text) { saveBoxWords(sentKey, text, keptWordsRef.current); noteDraftWrite(); }
      // Every other box of the key still showing these words, untouched, empties now (its save may
      // have stored them already, so the write above told nobody).
      draftTaking(sentKey, text, sentMark, keeperRef.current);
    }
    const keptSent = acceptsFiles && keepsKeyRef.current ? savedAttachments(sent) : [];
    const sending = sentKey && keptSent.length > 0 ? { key: sentKey, items: keptSent } : null;
    const sendingIds: ReadonlySet<string> = new Set(keptSent.map((a) => a.id));
    if (sending) { writeKeptAttachments(sentKey, keptSent); sendingAttachmentsRef.current = sending; sendingKept.set(sentKey!, sendingIds); }
    // Settled: the box's own attachments (if it still shows this draft) are what is kept now.
    const settleAttachments = () => {
      if (!sending || sendingAttachmentsRef.current !== sending) return;
      sendingAttachmentsRef.current = null;
      if (sendingKept.get(sentKey!) === sendingIds) sendingKept.delete(sentKey!);
      if (aliveRef.current && attachmentsKeyRef.current === sentKey) writeKeptAttachments(sentKey, savedAttachments(attachmentItemsRef.current));
      else writeKeptAttachments(sentKey, readKeptAttachments(sentKey).filter((a) => !keptSent.some((k) => k.id === a.id)));
    };
    resetInput(true);
    const origin: DraftOrigin | undefined = sentKey
      ? { key: sentKey, text, sent: sentMark, ...(dictation.dictation ? { dictation: dictation.dictation } : {}) }
      : undefined;
    const failed = () => {
      // Its attachments go back to the box or stay kept (below): not cleared as sent.
      if (sending && sendingAttachmentsRef.current === sending) sendingAttachmentsRef.current = null;
      if (sentKey && sendingKept.get(sentKey) === sendingIds) sendingKept.delete(sentKey);
      if (sentKey) unmarkDraftSent(sentKey, sentMark);
      // This box, still on the key: a box that went (a card that left with its send) restores nothing itself.
      const here = aliveRef.current && sentKey === draftKeyRef.current;
      // Sent before its voice was words: those come back, never the mark that stood for them. Not heard: it is kept, with its recording.
      const back = textBack(text);
      if (back !== text) {
        clearSentDraft(sentKey, text, sentMark);
        if (back === null) return;
        if (here) restoreInput(back, sent); else if (sentKey) draftSentBack(sentKey, back, sentMark, keeperRef.current, shownDraft(sentKey));
        return;
      }
      // A session send's refused words live on in their own row (origin, useSessionSend): words
      // typed (or arrived) since the send stay in the box, alone. With no row to hold them (every
      // other box: a card's, a dock's, a notes chat's), restoreInput puts the failed words back in
      // front of what was typed. A refused save has no such row: its words always come back.
      // Decided here, by the store, never by the caller (tests/web/refused-words-come-back-guard.test.ts).
      const ownRow = !!origin && kind === 'send' && refusedRowHolds(origin);
      if (here && ownRow && composeRefs(valueRef.current, tableRef.current).trim()) return;
      // The failed words are the draft again unless it was edited since the send (drafts.ts).
      const restored = origin ? claimFailedDraft(origin) : 0;
      // The box shows another draft now, or is gone: the attachments go back to the one they were
      // sent from, in front of any picked there during the send (both kept, the sent ones first).
      const keepSentAttachments = () => {
        if (here || !sentKey || !acceptsFiles) return;
        const kept = readKeptAttachments(sentKey);
        writeKeptAttachments(sentKey, [...savedAttachments(sent).filter((a) => !kept.some((k) => k.id === a.id)), ...kept]);
      };
      if (origin && !restored) {
        if (ownRow || !sentKey) return;
        // Edited since (here, or in another box of the key, or the box drawn in place of a gone one):
        // the refused words go in front of what each holds, never over it, and the store keeps the
        // same (drafts.ts draftSentBack): never lost, whether a box is left or not (keeping words wins).
        // What the key's boxes hold now (never the words of a later send on its way).
        const held = shownDraft(sentKey);
        if (here) restoreInput(text, sent, undefined, held);
        keepSentAttachments();
        draftSentBack(sentKey, text, sentMark, keeperRef.current, held);
        return;
      }
      if (here) restoreInput(text, sent, restored);
      else keepSentAttachments();
      // Every other box of the key (the one drawn in place of a card that left) shows them again.
      if (sentKey && restored) draftSentBack(sentKey, text, sentMark, keeperRef.current);
    };
    try {
      const result = cb(message, imgs.length > 0 ? imgs : undefined, origin);
      if (result instanceof Promise) {
        result.then((ok) => {
          if (ok) { clearSentDraft(sentKey, text, sentMark); settleAttachments(); accepted(); }
          else failed();
        }).catch(failed);
      } else {
        clearSentDraft(sentKey, text, sentMark);
        settleAttachments();
        accepted();
      }
    } finally {
      // The owner hears of the emptied box here, however its handler ends, and only once it has run: a handler takes
      // what goes with the words while they are still in the box as the owner knows it (card-field-lock.ts).
      tellValue(valueRef.current, tableRef.current);
    }
  };

  /** "Send in split" was pressed for the send on its way (handleSendInSplit). */
  const splitSendRef = useRef(false);
  /**
   * THE one way the box's words leave it (Send, Interrupt & send, Save for later): each asks here
   * first, and goes only on true. Words that waited for an input method land first: they belong
   * to this message. While one is still composing they cannot land, so the leaving waits for the
   * end of the composition and goes then (landHeld).
   */
  const wordsLeaveBox = (how: Leaving): boolean => {
    const left = wordsLeave(dictationRef.current, how);
    dictationRef.current = left.d;
    for (const arrival of left.due) landArrival(arrival);
    return left.now;
  };

  const sendNow = () => {
    if (!wordsLeaveBox('send')) return;
    const cur = liveText();
    // The message = the prose with each `@[label]` token swapped for its tag. A
    // reference with no words is a complete message ("look at this task").
    const body = cur.trim();
    const text = composeRefs(cur, tableRef.current);
    // A token the table knows was swapped, so the message carries a reference.
    const hasRefs = text !== body;
    if ((!text && !hasAttachments && !allowEmptySend) || disabled || sendBlocked || queueFull) return;
    // Every attachment must be up first; the strip says which one it waits for.
    if (attachments.failed > 0) return;
    if (attachments.pending > 0) { setSendWhenReady('send'); return; }
    setSendWhenReady(false);
    // Taken once here: a command the box runs itself is no send, and leaves no split behind.
    const inSplit = splitSendRef.current;
    splitSendRef.current = false;

    // The send waited for the dictation (useSendAfterDictation), so the mic is
    // idle here and its words are in the message; the discard is a no-op belt.
    micControlRef.current?.discard();

    // Control commands: intercepted by UI, not sent as text to Claude. Only with
    // no reference in the text: a message carrying references is a message, and
    // swallowing it as a command would drop them.
    if (isSessionMode && !hasRefs && !hasAttachments && body === '/model' && onControlCommand) {
      onControlCommand('model');
      resetInput();
      return;
    }

    // In session mode, slash commands are sent as regular text (to Claude Code)
    // Only intercept in main chat mode (showCommands + no sessionCommands)
    if (showCommands && !isSessionMode && !hasRefs && !hasAttachments && body.startsWith('/')) {
      const spaceIndex = body.indexOf(' ');
      const name = spaceIndex === -1 ? body.slice(1) : body.slice(1, spaceIndex);
      const args = spaceIndex === -1 ? undefined : body.slice(spaceIndex + 1).trim() || undefined;

      if (name) {
        const cmd = getCommand(name);
        if (cmd) {
          resetInput();
          onCommand?.(cmd, args);
          return;
        }
      }
    }

    // Send as regular message (includes session slash commands). A split send opens
    // the reading pane first, on what the reader sees before the chat follows the send.
    if (inSplit) onSendInSplit?.();
    dispatchSend(onSend, text, attachments.items, cur);
  };

  const closePalette = useCallback(() => {
    skillsOnlyRef.current = false;
    setPaletteOpen(false);
    setPaletteResults(NO_RESULTS);
    setSelectedIndex(0);
  }, []);

  const handleSelectCommand = useCallback((cmd: PaletteItem) => {
    const cur = liveText();
    // Control commands: trigger UI action, don't insert text
    if (cmd.source === 'control' && onControlCommand) {
      onControlCommand(cmd.name);
      resetInput();
      return;
    }
    if (cmd.source === 'app' && onCommand && 'execute' in cmd) {
      onCommand(cmd as SlashCommand);
      resetInput();
      return;
    }
    // Both modes: splice the command over the active "/query" span (user presses
    // Enter to execute). Falls back to whole-input replace if the span is stale.
    const at = slashIndexRef.current;
    const end = slashEndRef.current;
    const inserted = `/${cmd.name} `;
    const spanValid = at >= 0 && end >= at && end <= cur.length;
    const newValue = spanValid
      ? cur.slice(0, at) + inserted + cur.slice(end)
      : inserted;
    const newCaret = spanValid ? at + inserted.length : inserted.length;
    applyText(newValue);
    saveComposed(newValue);
    closePalette();
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(newCaret, newCaret);
    }
  }, [onCommand, onControlCommand, closePalette, saveComposed, applyText]);

  // Replace the active "@query" span with the selected path, then close the popup.
  // The popup hands back an absolute path (avoids ambiguity about what a relative
  // ref resolves against). Splice between the stored "@" index and query-end index
  // rather than the live caret — mouse picks don't reliably keep the caret in place.
  const handleMentionSelect = useCallback((absPath: string) => {
    const cur = liveText();
    const at = mentionAtIndexRef.current;
    const end = mentionEndRef.current;
    if (at < 0 || end < at) { closeMention(); return; }
    const ref = formatMentionPath(absPath) + ' ';
    pickedFilesRef.current.add(ref.trimEnd());
    const newValue = cur.slice(0, at) + ref + cur.slice(end);
    applyText(newValue);
    saveComposed(newValue);
    closeMention();
    const newCaret = at + ref.length;
    const ta = textareaRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(newCaret, newCaret);
    }
  }, [saveComposed, closeMention, applyText]);

  // Rewrite the "@query" text in place and keep the palette open: a source
  // keyword's tab left drops the keyword ("@slack memory" becomes "@memory"), and
  // directory navigation (below) writes its browse path the same way.
  const handleMentionSetQuery = useCallback((query: string) => {
    const cur = liveText();
    const at = mentionAtIndexRef.current;
    const end = mentionEndRef.current;
    if (at < 0 || end < at) return;
    const inserted = `@${query}`;
    const newValue = cur.slice(0, at) + inserted + cur.slice(end);
    applyText(newValue);
    saveComposed(newValue);
    const newCaret = at + inserted.length;
    mentionEndRef.current = newCaret;
    setMentionQuery(query);
    const ta = textareaRef.current;
    if (ta) { ta.focus(); ta.setSelectionRange(newCaret, newCaret); }
  }, [saveComposed, applyText]);

  // Rewrite the "@query" span so the palette browses `absDir` (descend into a
  // dir / go to the parent / jump to a recent folder). The query text IS the
  // browse state, so navigation rewrites it: relative to the mention root when
  // under it (short + portable), absolute otherwise. Keeps the popup open.
  const handleMentionNavigate = useCallback((absDir: string) => {
    const at = mentionAtIndexRef.current;
    const end = mentionEndRef.current;
    if (at < 0 || end < at) return;
    const rel = mentionCwd ? relativeTo(mentionCwd.replace(/\/+$/, ''), absDir) : absDir;
    // Back at the root → bare "@" (empty query browses the cwd again).
    const display = rel === '.' ? '' : rel.replace(/\/+$/, '');
    const query = display ? `${display}/` : '';
    handleMentionSetQuery(query);
    // A recents jump lands in the unified palette (the query no longer starts
    // with "?"), so keep the routing state in sync with what handleChange
    // would have computed for this text.
    const route = routeMention(query);
    if (route.kind === 'palette') {
      setMentionKind('palette');
      mentionKindRef.current = 'palette';
      setMentionOrder(enableEntityMention ? route.order : 'files-first');
    }
  }, [handleMentionSetQuery, mentionCwd, enableEntityMention]);

  // Entity pick: the "@query" span becomes the reference's inline `@[label]`
  // token, right where the "@" was, with a space after it, exactly like a file
  // pick (the tag replaces the token only when the message is composed, where
  // the bubble renders it as a pill and the server appends a reference card).
  // The caret lands after the token, ready for the rest of the sentence.
  const handlePickRef = useCallback((tag: string) => {
    const cur = liveText();
    const at = mentionAtIndexRef.current;
    const end = mentionEndRef.current;
    if (!tag || at < 0 || end < at) { closeMention(); return; }
    const tail = cur.slice(end);
    // The tag rides the candidate text so the ONE normalizer turns it into the
    // token and teaches the table what it stands for. Head and tail hold no tag
    // (they are already in box form), so only the tag changes length.
    const sep = /^\s/.test(tail) ? '' : ' ';
    const split = applyText(cur.slice(0, at) + tag + sep + tail);
    saveComposed(split.body, split.table);
    closeMention();
    const newCaret = split.body.length - tail.length;
    const ta = textareaRef.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(newCaret, newCaret);
    }
  }, [applyText, saveComposed, closeMention]);

  // The references the box draws as pills, one unit each for the keys and the
  // caret (useComposerPills). `value` changes whenever the table does, so this
  // render reads the table that goes with it.
  const pills = useComposerPills({
    textareaRef,
    value,
    table: tableRef.current,
    active: mentionOpen ? { start: mentionAtIndexRef.current, end: mentionEndRef.current } : null,
    pickedFiles: pickedFilesRef.current,
    ...(namedPills ? { named: namedPills } : {}),
    writeCut: (cut) => {
      applyText(cut.text);
      saveComposed(cut.text);
      const el = textareaRef.current;
      if (!el) return;
      fitTextarea(el);
      el.setSelectionRange(cut.caret, cut.caret);
    },
  });

  /** Put a recalled message (or, past the newest, nothing) in the box, the
   *  caret at its end, ready to add to it (on a message of several lines
   *  ArrowUp first walks its lines). Not saved as a draft: an untouched recall
   *  is the empty box still (an edit makes it one). */
  const showRecalled = (ta: HTMLTextAreaElement, step: { index: number; entry: string }, total: number) => {
    const split = applyText(step.entry, { keepRefs: false });
    recallRef.current = step.index >= 0 ? { index: step.index, entry: step.entry, text: split.body, total } : null;
    setRecallShown(step.index >= 0 ? { index: step.index, total, text: split.body } : null);
    fitTextarea(ta);
    ta.setSelectionRange(split.body.length, split.body.length);
    ta.scrollTop = ta.scrollHeight;
  };

  /** The "+" menu's row: one ArrowUp, from an empty box or an untouched recall. */
  const recallLast = () => {
    setPlusOpen(false);
    const ta = textareaRef.current;
    if (!ta || !promptRecallKey) return;
    ta.focus();
    const entries = recallPrompts(promptRecallKey);
    const step = stepRecall({
      dir: -1, entries, pos: recallRef.current,
      current: valueRef.current, empty: valueRef.current === '' && attachmentItemsRef.current.length === 0, atEdge: () => true,
    });
    if (step) showRecalled(ta, step, entries.length);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    // A key no input method is handling says none composes, whether its end was heard or not (R4).
    if (!e.nativeEvent.isComposing && e.keyCode !== 229) inputSaid(false);
    // Shift+Tab: caller-defined mode cycle (sessions: permission mode), except
    // while the "@" palette has source tabs, where it steps back one tab.
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (mentionOpenRef.current && mentionKindRef.current === 'palette' && !e.nativeEvent.isComposing
        && mentionPaletteRef.current?.cycleSource(-1)) {
        mentionTabSwitchedRef.current = true;
        return;
      }
      onToggleMode?.();
      return;
    }

    if (!mentionOpenRef.current && !e.nativeEvent.isComposing && pills.onKey(e)) return;

    // "@" mention keyboard nav (takes priority over the "/" palette; mutually
    // exclusive by trigger character). Unified palette: ↑/↓ move · ⇥ jump group ·
    // ⏎ pick (a dir descends) · ⌘/Ctrl+⏎ pick as-is · ← parent (only while the
    // query is path-shaped, so ordinary caret movement still works) · Esc close.
    // "@?" recents popup keeps its legacy bindings (→ into · ← up · ⌘⏎ select).
    if (mentionOpenRef.current) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      const isRecents = mentionKindRef.current === 'recents';
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (isRecents) mentionPopupRef.current?.move(1); else mentionPaletteRef.current?.move(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (isRecents) mentionPopupRef.current?.move(-1); else mentionPaletteRef.current?.move(-1);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); dismissMention(); return; }
      if (isRecents) {
        if (e.key === 'ArrowRight') { e.preventDefault(); mentionPopupRef.current?.into(); return; }
        if (e.key === 'ArrowLeft') { e.preventDefault(); mentionPopupRef.current?.up(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          if (e.metaKey || e.ctrlKey) mentionPopupRef.current?.selectCurrent();
          else mentionPopupRef.current?.into();
          return;
        }
      } else {
        // ⇥ / ⇧⇥ cycle the source tabs (All · Notes · Slack · Mail); with no
        // sources (an older server) ⇥ still jumps between the Tasks and Files groups.
        if (e.key === 'Tab') {
          e.preventDefault();
          const switched = mentionPaletteRef.current?.cycleSource(e.shiftKey ? -1 : 1) ?? false;
          if (!switched) mentionPaletteRef.current?.jumpGroup();
          mentionTabSwitchedRef.current = switched;
          return;
        }
        // ←/→ switch tabs only where the caret would otherwise leave the "@query"
        // (→ at its end, ← right after the "@"), or right after a switch. A
        // path-shaped query keeps ← for the parent directory (below).
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey
          && !(e.key === 'ArrowLeft' && /\/$/.test(mentionQuery))) {
          const ta = textareaRef.current;
          if (ta && arrowSwitchesTab({
            key: e.key,
            caret: ta.selectionStart,
            hasSelection: ta.selectionStart !== ta.selectionEnd,
            atIndex: mentionAtIndexRef.current,
            end: mentionEndRef.current,
            justSwitched: mentionTabSwitchedRef.current,
          }) && mentionPaletteRef.current?.cycleSource(e.key === 'ArrowRight' ? 1 : -1)) {
            e.preventDefault();
            mentionTabSwitchedRef.current = true;
            return;
          }
        }
        mentionTabSwitchedRef.current = false;
        if (e.key === 'Enter') {
          e.preventDefault();
          // ⌘/Ctrl+Enter is deliberately swallowed (it's the global send
          // shortcut) so the user can pick a folder as the reference.
          if (e.metaKey || e.ctrlKey) mentionPaletteRef.current?.selectCurrent();
          else mentionPaletteRef.current?.primary();
          return;
        }
        if (e.key === 'ArrowLeft' && /\/$/.test(mentionQuery)) {
          e.preventDefault();
          mentionPaletteRef.current?.up();
          return;
        }
      }
    }

    // Read palette state from ref to avoid stale closure issues —
    // React may not have flushed re-render from onChange before keydown fires
    const ps = paletteRef.current;
    // Skip IME composition (e.g. Chinese input selecting candidate)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (ps.open && ps.results.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((selectedNow.current + 1) % ps.results.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((selectedNow.current - 1 + ps.results.length) % ps.results.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.altKey)) {
        e.preventDefault();
        handleSelectCommand(ps.results[ps.selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        // Remember this "/" was dismissed so handleChange doesn't immediately
        // reopen the palette on the next keystroke for the same token.
        slashDismissedAtRef.current = slashIndexRef.current;
        closePalette();
        return;
      }
    }

    // ArrowUp / ArrowDown walk the person's earlier messages in this session
    // (prompt-recall.ts says when they take over from the caret).
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && promptRecallKey
      && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      const ta = textareaRef.current;
      const up = e.key === 'ArrowUp';
      const entries = recallPrompts(promptRecallKey);
      const step = ta ? stepRecall({
        dir: up ? -1 : 1,
        entries,
        pos: recallRef.current,
        current: valueRef.current,
        empty: valueRef.current === '' && attachmentItemsRef.current.length === 0,
        atEdge: () => caretOnEdgeLine(ta, up ? 'first' : 'last'),
      }) : null;
      if (step && ta) {
        e.preventDefault();
        showRecalled(ta, step, entries.length);
        return;
      }
      // An untouched recall of several lines: one press takes the caret to its
      // start (ArrowUp) or end (ArrowDown), the next goes on, not one press per line.
      const held = recallRef.current;
      if (ta && held && held.text === valueRef.current && ta.selectionStart === ta.selectionEnd) {
        const at = up ? 0 : ta.value.length;
        if (ta.selectionStart !== at) {
          e.preventDefault();
          ta.setSelectionRange(at, at);
          return;
        }
      }
    }
    // Undo or Esc on an untouched recall: back to the empty box, as in a shell
    // (the browser's own undo knows nothing of a value set by script).
    const undo = e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
    const esc = e.key === 'Escape' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
    if ((undo || esc) && recallRef.current && recallRef.current.text === valueRef.current) {
      const ta = textareaRef.current;
      if (ta) {
        e.preventDefault();
        // Esc here is this box's: nothing around it closes on it too.
        if (esc) e.stopPropagation();
        showRecalled(ta, { index: -1, entry: '' }, 0);
        return;
      }
    }

    if (e.key === 'Enter') {
      if (e.shiftKey && !e.altKey && onShiftEnter?.()) { e.preventDefault(); return; }
      if (e.shiftKey || e.altKey || returnInsertsNewline()) {
        // Shift+Enter or Option+Enter → newline (default behavior); touch: always
        return;
      }
      e.preventDefault();
      handleSend();
    }
  };

  const handleChange = (newValue: string) => {
    lastInputAtRef.current = Date.now();
    // Emptied: none of the box's dictations is in it any more.
    if (!newValue.trim()) forgetDictatedTakes(draftKeyRef.current);
    // Edited: a recalled message is a draft from now on, even typed back to what it was.
    if (recallRef.current && newValue !== recallRef.current.text) { recallRef.current = null; setRecallShown(null); }
    // A pasted ref tag (someone copies a pill's markup, or a draft written by
    // another surface arrives through here) becomes its inline token.
    const split = applyText(newValue);
    saveComposed(split.body, split.table);
    if (split.body !== newValue) {
      // The text just moved under every span the detectors below rely on, so
      // stop here: caret to the end of the prose, popups closed.
      if (mentionOpenRef.current) closeMention();
      closePalette();
      paletteRef.current = { open: false, results: [], selectedIndex: 0 };
      const ta = textareaRef.current;
      if (ta) { ta.focus(); ta.setSelectionRange(split.body.length, split.body.length); }
      return;
    }

    // "@" mention detection: caret follows an "@" (at start or after whitespace)
    // with no whitespace in between. routeMention picks the surface: "@?" → the
    // recents popup; anything else → the unified palette, with the leading group
    // chosen by position/shape (line-start = sessions, path/mid-text = files).
    if (mentionEnabled || enableEntityMention) {
      const caret = textareaRef.current?.selectionStart ?? newValue.length;
      // While the palette is open for this "@", the query may grow across
      // single spaces (multi-word lookups for the hybrid search); a closed
      // palette keeps the strict no-whitespace trigger.
      const openAt = enableEntityMention && mentionOpenRef.current ? mentionAtIndexRef.current : -1;
      // No tag can be in the text here (they are `@[label]` tokens, which
      // detectMention knows not to read as a lookup), so any other "@" is a
      // real trigger.
      const m = detectMention(newValue, caret, openAt);
      if (m) {
        // Don't reopen a popup the user just dismissed with Esc for this same "@".
        if (m.atIndex === mentionDismissedAtRef.current) {
          mentionAtIndexRef.current = m.atIndex;
          mentionEndRef.current = caret;
          return;
        }
        mentionDismissedAtRef.current = -1; // a live "@" — clear any stale dismissal
        mentionAtIndexRef.current = m.atIndex;
        mentionEndRef.current = caret; // end of the "@query" span = current caret
        const route = routeMention(m.query);
        if (route.kind === 'recents') {
          if (!mentionEnabled) { if (mentionOpenRef.current) closeMention(); return; }
          setMentionKind('recents');
          mentionKindRef.current = 'recents';
        } else {
          setMentionKind('palette');
          mentionKindRef.current = 'palette';
          setMentionOrder(enableEntityMention ? route.order : 'files-first');
        }
        setMentionQuery(m.query);
        setMentionOpen(true);
        mentionOpenRef.current = true;
        return; // "@" and "/" are mutually exclusive triggers
      }
      mentionDismissedAtRef.current = -1; // no active "@" — reset dismissal memory
        if (mentionOpenRef.current) closeMention();
    }

    // Slash command detection: the caret follows a "/" at the input start or after
    // whitespace, with no whitespace or second "/" in between (so paths/URLs don't
    // false-fire). Works anywhere in the message, not just when the input is empty.
    const enablePalette = showCommands || isSessionMode;
    const slashCaret = textareaRef.current?.selectionStart ?? newValue.length;
    const s = enablePalette ? detectSlashCommand(newValue, slashCaret) : null;
    if (s && s.slashIndex !== slashDismissedAtRef.current) {
      const onlySkills = skillsOnlyRef.current && s.slashIndex === slashIndexRef.current;
      if (!onlySkills) skillsOnlyRef.current = false;
      slashDismissedAtRef.current = -1; // a live "/" — clear any stale dismissal
      slashIndexRef.current = s.slashIndex;
      slashEndRef.current = slashCaret;
      const query = s.query;
      const results: PaletteItem[] = isSessionMode ? sessionPaletteResults(query, onlySkills) : searchCommands(query).filter((item) => !onlySkills || item.source === 'skill');
      const open = results.length > 0;
      setPaletteResults(results);
      setPaletteOpen(open);
      setSelectedIndex(0);
      // Sync ref immediately so handleKeyDown reads correct state even before re-render
      paletteRef.current = { open, results, selectedIndex: 0 };
    } else {
      if (s && s.slashIndex === slashDismissedAtRef.current) {
        // Keep the span refs current so a later select-after-redetect stays correct.
        slashIndexRef.current = s.slashIndex;
        slashEndRef.current = slashCaret;
      } else {
        slashDismissedAtRef.current = -1; // no active "/" — reset dismissal memory
        slashIndexRef.current = -1;
        slashEndRef.current = -1;
      }
      closePalette();
      paletteRef.current = { open: false, results: [], selectedIndex: 0 };
    }
  };

  /**
   * Write dictated text into the composer. Drafts arrive every ~2s while the
   * user is still speaking and each one SUPERSEDES the last, so we remember the
   * span we wrote and overwrite it in place instead of appending. The final
   * transcription overwrites that same span and then releases it, which is what
   * makes the text usable the moment the user stops talking: the words they
   * watched appear are already in the box, at the caret, ready to send.
   *
   * Anything the user types elsewhere while dictating is untouched, because we
   * only ever replace [start, start+length) and re-derive the tail each time, and
   * the span moves with what is put in front of it (followBox). Someone typing
   * in the box while the words arrive keeps their caret, the words never go
   * into the word they are typing, and nothing is written while an input method
   * is composing (utils/dictation-landing.ts, where the rules are).
   *
   * ⚠️ A DRAFT CHANGES THE TEXT AND NOTHING ELSE. Focus and the caret move only
   * when the FINAL text lands (in a box the person is in, a draft puts the caret
   * back where the engine's write took it from, and that is all). `focus()` on this textarea collapses the document
   * selection in both engines (Chromium and WebKit), so if every draft focused,
   * a passage selected in a reply would survive the mic press and then vanish at
   * the first draft, while the person is still speaking. The selection must last
   * through the drafts as well as the press.
   * Writing the VALUE of an unfocused box leaves the selection alone
   * (in both engines), which is all a draft needs: it is a preview of words
   * in flight, and the caret is placed once, when there is something final to
   * place it after.
   */
  /**
   * The one place a dictation writes the box: the text, then the selection, then the focus, in
   * one task, and only then is the text taken in. A caret placed a frame later leaves a letter
   * typed in between behind it. And handleChange reads the caret for "@" and "/":
   * read while the engine still had it at the end of the box, it closed the popup of someone
   * typing "@fo" when a draft landed.
   */
  const putDictation = (write: BoxWrite) => {
    const el = textareaRef.current;
    if (el) {
      if (el.value !== write.text) el.value = write.text;
      if (write.caret) el.setSelectionRange(write.caret.from, write.caret.to);
      if (write.focus) el.focus();
    }
    // The dictation's own write is no edit for its places to follow.
    shownTextRef.current = write.text;
    handleChange(write.text);
  };

  useLeftTake(draftKey, { mic: micControlRef, el: textareaRef, dictation: dictationRef, shown: shownTextRef, put: putDictation });

  /** Words land now. Whether they are in the box after it (a refined final may find its words gone). */
  const landArrival = (arrival: Arrival): boolean => {
    const cur = liveText();
    const el = textareaRef.current;
    // On an unfocused box that is the caret it last had, which is the right spot; where nobody put one, the end.
    const at = caretOf(el), box = { text: cur, from: at?.from ?? cur.length, to: at?.to ?? cur.length, focused: !!el && document.activeElement === el };
    if (arrival.kind === 'refine') {
      const refined = landRefined(dictationRef.current, box, arrival.words, arrival.provisional);
      if (!refined) return false;
      dictationRef.current = refined.d;
      if (refined.write) putDictation(refined.write);
      return true;
    }
    const isDraft = arrival.kind === 'draft';
    // Last moment the page's selection still exists: the final's focus move collapses
    // it. The host gets to keep the passage the user was dictating about before it
    // goes (idempotent: a stop can deliver twice, provisional then refined).
    if (!isDraft) onDictationInsert?.();
    const landed = landWords(dictationRef.current, box, arrival.words, isDraft);
    dictationRef.current = landed.d;
    putDictation(landed.write);
    return true;
  };

  /** Words arrived: they land now, or wait for the input method that is composing in the box. */
  const takeArrival = (arrival: Arrival): boolean => {
    const taken = arrive(dictationRef.current, arrival, liveText());
    dictationRef.current = taken.d;
    return taken.now ? landArrival(arrival) : taken.taken;
  };

  const writeDictation = (text: string, isDraft: boolean) => { takeArrival({ kind: isDraft ? 'draft' : 'final', words: text }); };

  /** The composition is over: the words that waited for it land, in the order they came, and a leaving that waited goes. */
  const landHeld = () => {
    const ended = compositionEnded(dictationRef.current);
    dictationRef.current = ended.d;
    for (const arrival of ended.due) landArrival(arrival);
    // The take those words were of is over for the mic by now: its typed record was kept for this landing.
    if (ended.due.length > 0 && !micControlRef.current?.busy?.()) dictationRef.current = takeSettled(dictationRef.current);
    // Through its gate: a take begun meanwhile is waited for. A press that waits at one of the
    // gates (for the mic) owns the send: going through its own gate would cancel it, and
    // through another would take its place, though it is the one the person pressed last.
    // Asked of the gates at this moment: their `waiting` is the last render's.
    const gates = leaveGatesRef.current;
    if (ended.leaving && gates && !Object.values(gates).some((gate) => gate.isWaiting())) gates[ended.leaving].send();
  };
  // Not for a box that is gone.
  compositionEndRef.current.land = () => { if (textareaRef.current) landHeld(); };

  // An input method composing in the box (pinyin: every key is inside a composition). The rule
  // and its ways out are in utils/dictation-landing.ts (R4).
  const compositionStart = () => {
    compositionEndRef.current.seq++;
    dictationRef.current = compositionStarted(dictationRef.current);
  };
  const compositionEnd = () => landAfterComposition(compositionEndRef);
  /** What a key or an input event says of the input method: a compositionstart or a compositionend that was never heard is made up for here. */
  const inputSaid = (composing: boolean | undefined) => {
    const said = composingSaid(dictationRef.current, composing);
    // A composition whose start was not heard is one more: a landing asked for before it would write under it.
    if (said.d.composing && !dictationRef.current.composing) compositionEndRef.current.seq++;
    dictationRef.current = said.d;
    if (said.over) landAfterComposition(compositionEndRef);
  };
  /**
   * The box lost the focus: no input method composes in it any more, heard or not. Unless the
   * whole window lost it (another app in front): an input method may keep its letters open
   * then, and a landing would write under them. The person's next key, input event or
   * compositionend after they are back ends that one.
   */
  const boxLeft = () => {
    const windowLost = typeof document.hasFocus === 'function' && !document.hasFocus();
    if (!windowLost && waitsForComposition(dictationRef.current)) landAfterComposition(compositionEndRef);
  };

  /** The take is over, with words or without. */
  const micSettled = () => { dictationRef.current = takeSettled(dictationRef.current); };

  /**
   * A draft was delivered as the result so the user could act on it immediately,
   * and the authoritative transcription has now arrived. Swap it in ONLY if that
   * exact text is still where we put it: if the user has typed over it, sent it,
   * or started dictating again, the newer text wins and this is dropped. Silently
   * replacing text someone is already editing is worse than a slightly rougher
   * transcript.
   *
   * Returns whether the box now holds `finalText` where `provisional` was: a
   * Retry after a partial failure inserts the complete words when it is false.
   */
  // Voice conversation's words in flight: drafted into the box like dictation, and taken out
  // again once the take went out by voice (it shows in the transcript then), never sent from here.
  // The box as it was before the voice wrote in it: taking the words out restores it exactly
  // (the separators dictation adds around a span go too), unless it was edited meanwhile.
  const voiceBaseRef = useRef<string | null>(null);
  useEffect(() => {
    if (voiceText) {
      if (voiceBaseRef.current === null) voiceBaseRef.current = liveText();
      writeDictation(voiceText, true);
      return;
    }
    const base = voiceBaseRef.current;
    if (base === null) return;
    voiceBaseRef.current = null;
    const span = dictationRef.current.span;
    if (!span) return;
    const cur = liveText();
    dictationRef.current = { ...dictationRef.current, span: null };
    const without = cur.slice(0, span.start) + cur.slice(span.start + span.length);
    handleChange(without.trim() === base.trim() ? base : without);
    // writeDictation and handleChange read the box at call time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceText]);

  const refineDictation = (finalText: string, provisional: string): boolean =>
    takeArrival({ kind: 'refine', words: finalText, provisional });

  const handlePaste = (e: ClipboardEvent) => {
    // Excel/Word/PowerPoint ship a picture of the selection ALONGSIDE the real
    // HTML, so the image branch below used to win and attach a screenshot of
    // the cells. For an Office clipboard the text is what was copied.
    // A box that takes files takes any pasted file (one copied in Finder), not only pictures.
    const pastedFiles = acceptsFiles
      ? (isOfficeClipboardHtml(e.clipboardData?.getData('text/html')) ? [] : Array.from(e.clipboardData?.files ?? []))
      : pastedImageFiles(e);
    if (pastedFiles.length > 0) {
      e.preventDefault();
      processFiles(pastedFiles);
      return;
    }
    // Rich text from a wiki/doc editor: its text/plain flavour loses list
    // markers and nesting, so rebuild markdown from the text/html flavour.
    // Inserts via execCommand, so React's onChange (handleChange) still runs.
    pasteRichTextAsMarkdown(e, textareaRef.current);
  };

  // Text dragged within (or into) the session note at the top of the card is the
  // note editor's own drag: only files are the composer's.
  const isNoteTextDrag = (e: DragEvent) =>
    !Array.from(e.dataTransfer?.types ?? []).includes('Files')
    && e.target instanceof Element && !!e.target.closest('.session-notes');

  const handleDragOver = (e: DragEvent) => {
    if (isNoteTextDrag(e)) return;
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    // Moving onto a child of the box (the text, a card) is not leaving it.
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setDragOver(false);
  };

  const handleDrop = (e: DragEvent) => {
    if (isNoteTextDrag(e)) return;
    e.preventDefault();
    setDragOver(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      processFiles(files);
    }
  };

  // The whole session panel takes dropped files, not only this box: people drop
  // a log onto the conversation, and the panel says so while files are over it
  // (joinDropZone: one panel, its main box takes them).
  const processFilesRef = useRef(processFiles);
  processFilesRef.current = processFiles;
  useEffect(() => {
    if (!acceptsFiles) return;
    guardPageDrop();
    const box = containerRef.current;
    const zone = box?.closest<HTMLElement>('.session-panel');
    if (!box || !zone) return;
    const primary = !!box.closest('.session-panel-input:not(.tree-split-input)');
    return joinDropZone(zone, { primary, take: (files) => processFilesRef.current(files) });
  }, [acceptsFiles]);

  const handleAttachClick = () => {
    setPlusOpen(false);
    fileInputRef.current?.click();
  };

  // The chat's camera: a panel above the box, or the
  // phone's own camera where this page cannot open one (plain http).
  const camera = useComposerCamera({
    light: !!light,
    resetKey: `${draftKey ?? ''}\u0000${sessionMentionSelfId ?? ''}`,
    acceptsFiles,
    attachments,
    processFiles,
    setNotice: (notice) => {
      clearTimeout(attachNoticeTimer.current);
      setAttachNotice(notice);
      if (notice) attachNoticeTimer.current = setTimeout(() => setAttachNotice(null), 8000);
    },
    pickFile: () => fileInputRef.current?.click(),
    micBusy: () => !!micControlRef.current?.busy?.(),
    closeMenu: () => setPlusOpen(false),
    focusBox: () => textareaRef.current?.focus(),
  });
  // The More actions row (a flyout of the rare actions) shows when it has a row to hold.
  const moreShown = camera.enabled || !!promptRecallKey || !!moreActions.length;

  // setRangeText updates the caret before the input event detects the inserted shortcut.
  const insertShortcut = (trigger: string, opts?: { skills?: boolean }) => {
    setPlusOpen(false);
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret);
    const needSpace = before.length > 0 && !/\s$/.test(before);
    const inserted = (needSpace ? ' ' : '') + trigger;
    el.setSelectionRange(caret, caret);
    el.setRangeText(inserted, caret, caret, 'end');
    if (opts?.skills) {
      skillsOnlyRef.current = true;
      slashIndexRef.current = caret + (needSpace ? 1 : 0);
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const insertSchedulePrompt = () => {
    setPlusOpen(false);
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const prefix = 'Set up a trigger or cron job: ';
    const next = keepCommandFirst(el.value, (text) => text.trimStart().startsWith(prefix) ? text : `${prefix}${text}`);
    // The input event below is what moves the dictation's places with the text (followBox).
    if (next !== el.value) el.setRangeText(next, 0, el.value.length, 'end');
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const handleFileChange = () => {
    const files = fileInputRef.current?.files;
    if (files && files.length > 0) {
      processFiles(files);
    }
    // Reset input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const interruptNow = () => {
    if (!wordsLeaveBox('interrupt')) return;
    const cur = liveText();
    setSendMenuOpen(false);
    const text = composeRefs(cur, tableRef.current);
    if ((!text && !hasAttachments) || disabled || sendBlocked || !onInterruptSend || attachments.failed > 0) return;
    if (attachments.pending > 0) { setSendWhenReady('interrupt'); return; }
    setSendWhenReady(false);
    dispatchSend(onInterruptSend, text, attachments.items, cur);
  };

  // Save for later: the words and pictures go aside, not to the session; a refused save puts them back.
  const saveNow = () => {
    if (!wordsLeaveBox('save')) return;
    const cur = liveText();
    setSendMenuOpen(false);
    const text = composeRefs(cur, tableRef.current);
    if ((!text && !hasAttachments) || disabled || sendBlocked || !onSaveForLater || attachments.failed > 0 || attachments.pending > 0) return;
    dispatchSend(onSaveForLater, text, attachments.items, cur, 'save');
  };

  // Send (the button, Enter, Interrupt & send) waits for a live dictation's words.
  const sendGate = useSendAfterDictation([micControlRef], sendNow, draftKey);
  const interruptGate = useSendAfterDictation([micControlRef], interruptNow, draftKey);
  const saveGate = useSendAfterDictation([micControlRef], saveNow, draftKey);
  // This render's gates, for what goes later by itself: a send that waited for its uploads, a
  // leaving that waited for a composition (landHeld).
  const leaveGatesRef = useRef<Record<Leaving, { send: () => void; isWaiting: () => boolean }> | null>(null);
  leaveGatesRef.current = { send: sendGate, interrupt: interruptGate, save: saveGate };
  useEffect(() => {
    if (!sendWhenReady || (attachments.pending > 0 && attachments.failed === 0)) return;
    if (attachments.failed > 0) { setSendWhenReady(false); return; }
    // Still typing: the send waits for a pause of AUTO_SEND_PAUSE_MS.
    const quiet = Date.now() - lastInputAtRef.current;
    if (quiet < AUTO_SEND_PAUSE_MS) {
      const t = setTimeout(() => setAutoSendTick((n) => n + 1), AUTO_SEND_PAUSE_MS - quiet);
      return () => clearTimeout(t);
    }
    const how = sendWhenReady;
    setSendWhenReady(false);
    leaveGatesRef.current?.[how].send();
  }, [sendWhenReady, attachments.pending, attachments.failed, autoSendTick]);
  // Another draft in the box: what was waiting to send was the previous one's.
  useEffect(() => { setSendWhenReady(false); splitSendRef.current = false; }, [draftKey]);
  // Where the view moves on with the Send (voice/said-now.ts), it goes before its voice is words: a mark stands for them.
  const saysNow = useContext(SendsVoiceNow), handing = useRef(false);
  const sendSaid = async () => {
    // One press, one message: the recorder takes a moment to give its clip.
    if (handing.current) return;
    handing.current = true;
    try {
      const handed = await (micControlRef.current?.handOff?.() ?? Promise.resolve(null));
      // Nothing to hand over (a recording heard a second time): the send waits for its words, as anywhere.
      if (!handed) { if (micControlRef.current?.busy?.()) leaveGatesRef.current?.send.send(); return; }
      const { landed, ...clip } = handed, text = liveText(), el = textareaRef.current, { span, last } = dictationRef.current;
      const shown = landed !== null ? (last?.text === landed ? { start: last.start, words: landed } : null)
        : span ? { start: span.start, words: text.slice(span.start, span.start + span.length) } : null;
      const around = aroundTake(text, el && document.activeElement === el ? el.selectionEnd : text.length, shown, landed !== null);
      const marked = around && await markedText(clip, around);
      // He stepped on in that moment: the box is gone, his words still go.
      if (!aliveRef.current) {
        const words = marked ?? text.trim(), key = draftKeyRef.current;
        if (words && await onSend(words) !== false && key && readDraft(key) === text) writeDraft(key, '');
        return;
      }
      dictationRef.current = noDictation();
      if (marked) putDictation({ text: marked, caret: null, focus: false });
      leaveGatesRef.current?.send.send();
    } finally { handing.current = false; }
  };
  // A plain send is never a split one (a split send waiting on its words is cancelled by it).
  const handleSend = () => {
    splitSendRef.current = false;
    if (saysNow && attachments.items.length === 0 && micControlRef.current?.busy?.()) void sendSaid(); else sendGate.send();
  };
  const handleInterruptSend = () => { splitSendRef.current = false; interruptGate.send(); };

  const handleStop = () => {
    setSendMenuOpen(false);
    onStop?.();
  };

  // The split opens with the send itself (sendNow), never for a send that does not go:
  // one waiting on its words or uploads opens it when it goes, a cancelled one never.
  const handleSendInSplit = () => {
    setSendMenuOpen(false);
    splitSendRef.current = !sendGate.waiting;
    sendGate.send();
  };

  const hasInput = !!(value.trim() || hasAttachments);
  // A live dictation counts as input: its words are on their way, and Send waits for them.
  const canSend = !disabled && !sendBlocked && !queueFull && attachments.failed === 0 && (hasInput || !!allowEmptySend || sendGate.micBusy || sendGate.waiting);
  // Saving needs words, not a free queue: a full queue is just when putting one aside helps.
  const canSave = !disabled && !sendBlocked && attachments.failed === 0 && attachments.pending === 0 && (hasInput || saveGate.micBusy || saveGate.waiting);

  // Claude-style primary action swap: while a turn is streaming and the composer is
  // EMPTY, the primary button is a square STOP (there is nothing to send anyway).
  // The moment the user types, it flips back to send (which queues mid-turn).
  const showStopPrimary = !!isStreaming && !hasInput && !allowEmptySend && !!onStop && !sendGate.micBusy && !sendGate.waiting;

  // The primary send action always sends the composed message. Its title reflects
  // whether a live turn is running (queue / interrupt) so the icon-only button
  // stays self-explanatory. The overflow "▾" exposes Interrupt / Stop while streaming.
  let sendTitle = sendTitleProp ?? 'Send';
  if (attachments.failed > 0) sendTitle = 'An attachment did not upload: retry or remove it';
  else if (sendWhenReady && attachments.pending > 0) sendTitle = 'Sends when the uploads finish';
  else if (attachments.pending > 0) sendTitle = 'Send once the attachments finish uploading';
  // What the send waits for (an upload) says more than where it will queue.
  const waitsOnAttachments = !!sendWhenReady || attachments.failed > 0;
  if (!waitsOnAttachments && isStreaming && !onInterruptSend) {
    sendTitle = queueFull ? 'Queue full' : 'Queue message (sends after the current turn)';
  } else if (!waitsOnAttachments && isStreaming && onInterruptSend) {
    sendTitle = 'Send (queues after the current turn)';
  }
  // The split-menu is only useful mid-turn with something composed (Interrupt & send /
  // Stop turn). When stop IS the primary button, the menu would be redundant.
  // "Send in split" is there whether or not a turn runs.
  const showSendMenu = !showStopPrimary && ((!!isStreaming && (!!onInterruptSend || !!onStop)) || !!onSendInSplit || (!!onSaveForLater && hasInput));

  // The primary action, built once: the full controls row wraps it in the split
  // group (with the "▾" menu beside it), the compact one-liner puts it straight
  // next to the text. One definition so the two variants can never drift.
  const primaryButton = showStopPrimary ? (
    <button
      className="chat-send-btn-icon chat-stop-btn-icon wn-input-send"
      onClick={handleStop}
      type="button"
      aria-label="Stop the running turn"
      title="Stop the running turn"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="none">
        <rect x="7" y="7" width="10" height="10" rx="1.5" />
      </svg>
    </button>
  ) : (
    <button
      className="chat-send-btn-icon wn-input-send"
      onClick={handleSend}
      disabled={!canSend}
      aria-disabled={sendOff && canSend ? true : undefined}
      {...(sendTestId ? { 'data-testid': sendTestId } : {})}
      type="button"
      aria-label={sendTitle}
      title={sendTitle}
      {...dictationWaitProps(sendGate)}
    >
      {ICON_SEND}
    </button>
  );

  return (
    <div
      ref={containerRef}
      className={`chat-input-container${compact ? ' is-compact' : ''}${dragOver ? ' drag-over' : ''}`}
      // Only while blocked: a composer that can send renders exactly as before.
      data-send-blocked={sendBlocked ? 'true' : undefined}
      onFocusCapture={() => takeFiles(true)}
      onPointerDownCapture={() => takeFiles(true)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <DrawingPad {...composerDrawing(draftKey, { drawingTarget, mentionSelfTaskId, sessionMentionSelfId, fileTarget })} open={drawingOpen} onClose={() => { setDrawingOpen(false); textareaRef.current?.focus(); }} onAttach={(file) => attachments.add([file])} canAttach={!disabled && !atAttachLimit} />
      {paletteOpen && (
        <CommandPalette
          commands={paletteResults}
          selectedIndex={selectedIndex}
          onSelect={handleSelectCommand}
          showSource={isSessionMode}
          onRefresh={isSessionMode && onRefreshSessionCommands ? handleRefreshCommands : undefined}
          refreshing={refreshing}
          footerNote={isSessionMode && sessionCommandsStatus?.degraded
            ? (sessionCommandsStatus.stillLoading
              ? (sessionCommandsStatus.source === 'cli'
                ? 'Still reading this host\'s commands: descriptions show when it is done'
                : 'Still reading this host\'s commands: built-in commands until then')
              : sessionCommandsStatus.source === 'cli'
                ? 'Host unreachable: descriptions missing, retrying…'
                : 'Host unreachable: showing built-in commands only, retrying…')
            : undefined}
        />
      )}
      {mentionOpen && mentionKind === 'palette' && (mentionEnabled || enableEntityMention) && (
        <MentionPalette
          ref={mentionPaletteRef}
          query={mentionQuery}
          order={mentionOrder}
          entitiesEnabled={!!enableEntityMention}
          selfSessionId={sessionMentionSelfId}
          selfTaskId={mentionSelfTaskId}
          cwd={mentionCwd}
          host={mentionHost}
          onPickRef={handlePickRef}
          onPickFile={handleMentionSelect}
          onNavigate={handleMentionNavigate}
          onSetQuery={handleMentionSetQuery}
          onClose={dismissMention}
        />
      )}
      {mentionOpen && mentionKind === 'recents' && mentionCwd && (
        <FileMentionPopup
          ref={mentionPopupRef}
          cwd={mentionCwd}
          host={mentionHost}
          query={mentionQuery}
          onSelect={handleMentionSelect}
          onNavigate={handleMentionNavigate}
          onClose={dismissMention}
        />
      )}
      {/* Queue indicator bar — dismissable, reappears when new messages queued */}
      {showQueue && (
        <div className="chat-queue-indicator">
          <span>{queueCount} message{(queueCount ?? 0) > 1 ? 's' : ''} queued</span>
          <NoticeClose onClose={() => setQueueDismissed(true)} label="Dismiss queue indicator" className="chat-queue-dismiss" />
        </div>
      )}
      {/* Composer card (D6): ONE bordered card holding everything —
          text row on top; controls row below: [+] · slot (Bypass/btw/Note) ·
          spacer · mic · send. Mic stays next to send. */}
      <ComposerCamera camera={camera} />
      {savedSlot}
      {overBoxSlot}
      <div className="chat-input-row">
        <div className={`chat-input-box wn-input${light || compact ? ' is-line' : ''}`} data-mic-bubble-anchor="" data-light={light ? 'true' : undefined}>
          {noteSlot}
          {contextPill}
          {/* Inline task context pill */}
          {focusedTask && onClearFocus && (
            <div className={`chat-input-task-pill${focusedTask.unread ? ' pill-unread' : ''}`}>
              <button
                className="pill-close"
                onClick={onClearFocus}
                title="Clear task focus"
                type="button"
                aria-label="Clear task focus"
              >{ICON_CROSS}</button>
              <StatusBadge status={focusedTask.status} phase={focusedTask.phase} task={focusedTask} />
              <span className="pill-title wn-title">{focusedTask.title}</span>
            </div>
          )}
          {/* Attachments: pictures and files, each with its own upload state */}
          <ComposerAttachmentStrip attachments={attachmentsUi} notice={attachNotice} sendWhenReady={!!sendWhenReady} kept={acceptsFiles && keepsKeyRef.current} onCancelSend={() => setSendWhenReady(false)} />
          {pills.on && <ComposerRefLayer textareaRef={textareaRef} segments={pills.segments} />}
          <textarea
            ref={textareaRef}
            className={`chat-input-textarea${pills.on ? ' has-ref-pills' : ''}`}
            data-draft-key={draftKey}
            {...(inputTestId ? { 'data-testid': inputTestId } : {})}
            defaultValue={initialDraft.body}
            style={keptBox}
            onChange={(e) => {
              followBox(dictationRef, shownTextRef, e.target.value, e.target.selectionStart ?? null, !!micControlRef.current?.busy?.());
              inputSaid((e.nativeEvent as Partial<InputEvent> | undefined)?.isComposing);
              handleChange(e.target.value);
            }}
            onCompositionStart={compositionStart}
            onCompositionEnd={compositionEnd}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={(e) => { caretLeft.current = e.currentTarget.value.length > 0; boxLeft(); }}
            // An empty box carries no hint text (SKILL.md rule 20); its name stays for a screen reader.
            {...(label || !(placeholder || focusedTaskTitle) ? { 'aria-label': label ?? 'Message' } : {})}
            placeholder={placeholder ?? (focusedTaskTitle ? `Ask about '${focusedTaskTitle}'…` : '')}
            disabled={disabled}
            rows={1}
            {...NO_AUTOFILL_PROPS}
          />
          {/* Compact: the send button sits IN the text row — no controls row at all. */}
          {compact && !sendBlocked && <div className="chat-input-compact-actions">{primaryButton}</div>}
          {/* Controls row inside the card */}
          {!compact && (
          <div className="chat-input-controls">
        {/* "+" attach menu — anchors a small popover of attachment actions */}
        {!light && (
        <div className="chat-plus-group">
          <button
            ref={plusBtnRef}
            className={`chat-plus-btn${plusOpen ? ' active' : ''}`}
            onClick={() => {
              // Opening: let each toggle load its value, so the switch is right by the
              // time the row paints instead of being fetched at mount. Outside the
              // state updater — React may run an updater twice, and a side effect in
              // there fires twice with it.
              const opening = !plusOpen;
              if (opening) for (const t of plusMenuToggles ?? []) t.onMenuOpen?.();
              setPlusOpen(opening);
            }}
            type="button"
            disabled={disabled}
            aria-label={plusLabel}
            aria-haspopup="menu"
            aria-expanded={plusOpen}
            title={plusLabel}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          {plusOpen && (
            <div ref={plusMenuRef} className="chat-plus-menu wn-overlay wn-menu" role="menu" onPointerDown={(event) => event.stopPropagation()} style={menuPlacementStyle(plusPlacement)}>
              <AfterSlotsDraw then={() => { if (controlsSay() !== menuDrawnFor) drawMenu((n) => n + 1); }} />
              <button
                className="chat-plus-menu-item"
                onClick={handleAttachClick}
                type="button"
                role="menuitem"
                disabled={atAttachLimit}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
                </svg>
                <span>{atAttachLimit ? 'Attachment limit reached' : acceptsFiles ? 'Attach files or images' : 'Attach image'}</span>
              </button>
              <button className="chat-plus-menu-item" type="button" role="menuitem" disabled={atAttachLimit} onClick={() => { setPlusOpen(false); setDrawingOpen(true); }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m16 3 5 5-12 12H4v-5L16 3Z" /><path d="m14 5 5 5" />
                </svg>
                <span>Draw</span>
              </button>
              {/* Shortcuts — the discoverable index of the composer's special
                  commands (each row inserts its trigger and opens its picker). */}
              {(enableEntityMention || mentionCwd || showCommands || isSessionMode) && (
                <>
                  <MenuHeading>Shortcuts</MenuHeading>
                  {(enableEntityMention || mentionCwd) && (
                    <button className="chat-plus-menu-item" onClick={() => insertShortcut('@')}
                      type="button" role="menuitem" title={mentionCwd ? (enableEntityMention ? 'Mention a task, file or folder with @' : 'Mention a file or folder with @') : 'Mention a task with @'}>
                      <span className="chat-plus-menu-key" aria-hidden="true">{ICON_AT}</span>
                      <span>{mentionCwd ? (enableEntityMention ? 'Mention a task or file' : 'Mention a file') : 'Mention a task'}</span>
                    </button>
                  )}
                  {(showCommands || isSessionMode) && (
                    <button
                      className="chat-plus-menu-item"
                      onClick={() => insertShortcut('/', { skills: true })}
                      type="button"
                      role="menuitem"
                      title="Pick a skill to run"
                    >
                      <span className="chat-plus-menu-key" aria-hidden="true">{ICON_SKILL}</span>
                      <span>Run a skill</span>
                    </button>
                  )}
                </>
              )}
              {/* Rows one click away (level 'menu'): the schedule shortcut where no task
                  stands behind the composer, else Snooze and Add a trigger. */}
              {(scheduleRow || !!menuActions.length || !!plusMenuChoices?.length) && (
                <>
                  {/* A named section (standard.md, Big menus): what acts on the task behind the
                      composer, or the schedule shortcut where there is none. */}
                  <MenuHeading>{scheduleRow && !menuActions.length && !plusMenuChoices?.length ? 'Schedule' : 'This task'}</MenuHeading>
                  {scheduleRow && (
                    <button
                      className="chat-plus-menu-item"
                      onClick={() => insertSchedulePrompt()}
                      type="button"
                      role="menuitem"
                      title="Describe what to watch or run and when; choose a change-based trigger or a scheduled cron job"
                    >
                      <span className="chat-plus-menu-key" aria-hidden="true">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                        </svg>
                      </span>
                      <span>Set up a trigger or cron job</span>
                    </button>
                  )}
                  <PlusMenuActionRows
                    lead="none"
                    actions={menuActions}
                    onSelect={(action) => selectPlusMenuAction(
                      action, plusBtnRef.current, () => setPlusOpen(false), plusBtnRef.current?.closest<HTMLElement>('.chat-input-box'),
                    )}
                  />
                  {plusMenuChoices?.map((c) => <PlusMenuChoiceRow key={c.id} choice={c} />)}
                </>
              )}
              {/* This chat: the session's own controls folded off the bar (Reply style, Side chat,
                  Session note), its on/off rows, then More's rare actions, so the menu ends with what opens more. */}
              {(!!addMenuRowIds.length || !!plusMenuToggles?.length || moreShown) && <MenuHeading>This chat</MenuHeading>}
              {!!addMenuRowIds.length && (
                <>
                  {addMenuRowIds.map((id) => {
                    const raw = addMenuControls!.handleRef.current?.state(id) ?? '';
                    // A folded side chat button reads its name plus its unread count: the row names it, so only the count stays.
                    const label = id === 'btw' && raw.startsWith(SIDE_CHAT_LABEL) ? raw.slice(SIDE_CHAT_LABEL.length).trim() : raw;
                    return (
                      <button
                        key={id}
                        type="button"
                        className="chat-plus-menu-item"
                        role="menuitem"
                        data-add-control={id}
                        onClick={() => {
                          setPlusOpen(false);
                          addMenuControls!.handleRef.current?.activate(id);
                        }}
                      >
                        {/* Its icon in the 16 px column, so its words start where every other row's do. */}
                        <span className="chat-plus-menu-key" aria-hidden="true">{id === 'output' ? ICON_SLIDERS : id === 'note' ? ICON_NOTE : ICON_CHAT}</span>
                        {/* Reply style has two styles and a press flips between them, so it names the
                            current one and nothing more: no chevron (a chevron is only for a row that
                            opens a choice) and no words about what a press does (the user struck
                            "switch to markdown" out of this row). */}
                        <span>{id === 'output' ? `Reply style${label ? `: ${label === 'rich' ? 'Rich' : 'Markdown'}` : ''}` : id === 'btw' ? SIDE_CHAT_LABEL : id === 'note' ? SESSION_NOTE_LABEL : id}</span>
                        {/* The slot at the row's end holds only what the control reports (a count), never words written here. */}
                        {label && id !== 'output' && (id !== 'note' || label !== SESSION_NOTE_LABEL) && <span className="chat-plus-menu-control-value">{label}</span>}
                      </button>
                    );
                  })}
                </>
              )}
              {/* On/off rows. `menuitemcheckbox` + aria-checked is the role a
                  toggle has in a menu; a native checkbox is banned here (its
                  macOS popup swallows pointerup — see web/src/AGENTS.md). The
                  menu stays OPEN on toggle: this is a setting the user may want
                  to flip and immediately see, not a command that dismisses. They sit
                  in This chat, above More, so the menu ends with what opens more. */}
              {!!plusMenuToggles?.length && (
                <>
                  {plusMenuToggles.map((t) => (
                    <button
                      key={t.id}
                      className="chat-plus-menu-item chat-plus-menu-toggle"
                      onClick={() => t.onToggle(!t.on)}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={t.on}
                      title={t.title}
                      data-toggle-id={t.id}
                    >
                      <ToggleSwitch decorative size="sm" checked={t.on} className="chat-plus-menu-switch" />
                      <span>{t.label}</span>
                    </button>
                  ))}
                </>
              )}
              {moreShown && (
                <ComposerMoreMenu>
                  {/* The camera lives in More, under "+", which keeps the top level of the menu short. */}
                  <CameraMenuRow camera={camera} disabled={atAttachLimit || !!disabled} />
                  {promptRecallKey && (() => {
                    const untouched = !!recallRef.current && recallRef.current.text === value && !hasAttachments;
                    const empty = (value === '' && !hasAttachments) || untouched;
                    const any = plusOpen && recallPrompts(promptRecallKey).length > 0;
                    // At the oldest already: nothing further back.
                    const oldest = untouched && recallShown?.index === 0;
                    const off = !empty || !any || oldest;
                    // Off rows say why in the label itself (a tooltip is easy to
                    // miss), and stay hoverable: aria-disabled, not `disabled`.
                    return (
                      <button
                        className={`chat-plus-menu-item${off ? ' is-off-said' : ''}`}
                        onClick={() => { if (!off) recallLast(); }}
                        type="button"
                        role="menuitem"
                        aria-disabled={off || undefined}
                        title={!any ? 'Nothing sent in this session yet' // empty-state-ok: tooltip
                          : oldest ? 'This is the first message you sent here'
                            : untouched ? 'Bring back the message you sent before this one. \u2191 and \u2193 step through them too'
                            : empty ? 'Bring back your last message here. In an empty box, \u2191 and \u2193 step through your earlier ones'
                              : 'Empty the box first: your draft is never replaced'}
                      >
                        <span className="chat-plus-menu-key" aria-hidden="true">{ICON_HISTORY}</span>
                        <span>{!any ? 'Recall: nothing sent yet' : oldest ? 'Recall: this is the first one'
                          : untouched ? 'Recall the one before' : empty ? 'Recall your last message' : 'Recall: empty the box first'}</span>
                      </button>
                    );
                  })()}
                  <PlusMenuActionRows
                    actions={moreActions}
                    onSelect={(action) => selectPlusMenuAction(
                      action, plusBtnRef.current, () => setPlusOpen(false), plusBtnRef.current?.closest<HTMLElement>('.chat-input-box'),
                    )}
                  />
                </ComposerMoreMenu>
              )}
            </div>
          )}
        </div>
        )}
        {/* Blocked: the send controls go, the box and its mic and "+" stay. */}
        {!sendBlocked && !light && controlsSlot}
        {!sendBlocked && !light && addMenuControls?.ids.filter((id) => id === 'btw' || id === 'note').map((id) => (
          <ComposerDirectControl key={id} id={id} handleRef={addMenuControls.handleRef} disabled={disabled} />
        ))}
        <span className="chat-input-controls-spacer" />
        {/* Which earlier message the box holds, while it is untouched. */}
        {recallShown && recallShown.text === value && (
          <span className="chat-recall-hint" aria-live="polite">
            <span className="chat-recall-hint-text">
              {recallShown.total === 1 ? 'Your only message here'
                : recallShown.index === recallShown.total - 1 ? `Last message (1 of ${recallShown.total})`
                  : recallShown.index === 0 ? `First message (${recallShown.total} of ${recallShown.total})`
                    : `${recallShown.total - recallShown.index} of ${recallShown.total} back`}
            </span>
            <span className="chat-recall-hint-keys wn-keyboard-only" aria-hidden="true">
              {recallShown.index > 0 && <><kbd className="wn-key">{'\u2191'}</kbd>older </>}<kbd className="wn-key">{'\u2193'}</kbd>newer
            </span>
          </span>
        )}
        <MicButton
          onTranscribe={(text) => writeDictation(text, false)}
          onDraft={(text) => writeDictation(text, true)}
          onRefine={refineDictation}
          onTake={(id, words) => noteDictatedTake(draftKeyRef.current, id, words)}
          onSettled={micSettled}
          controlRef={micControlRef}
          disabled={disabled || camera.micHeld}
          // A light box (one of many: an ask card's) is the Voice panel's Insert target only once
          // it is focused; the page's own composer stays the target on mount.
          {...(light ? { insertBox: () => textareaRef.current } : {})}
        />
        <input
          ref={fileInputRef}
          type="file"
          // The composer holds a second file input, the camera's capture input: pick this one by its id.
          data-testid="composer-file-input"
          {...(acceptsFiles ? {} : { accept: IMAGE_ACCEPT })}
          multiple
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        {!sendBlocked && (typeof sendSlot === 'function' ? sendSlot({ canSend }) : sendSlot)}
        {/* Send — icon button (↑). While streaming with an EMPTY composer the
            primary swaps to a square STOP (Claude-style); typing flips it back
            to send, which grows a split "▾" exposing Interrupt & send. */}
        {!sendBlocked && (
        <div className={`chat-send-group${showSendMenu ? ' has-menu' : ''}`} ref={sendGroupRef}>
          {primaryButton}
          {showSendMenu && (
            <>
              <button
                className="chat-send-caret"
                data-sends-words=""
                data-choice-exempt="split-button caret that opens the send menu, not a disclosure"
                onClick={() => setSendMenuOpen((o) => !o)}
                type="button"
                aria-label="More send options"
                aria-haspopup="menu"
                aria-expanded={sendMenuOpen}
                title="More send options"
              >
                <MenuCaret />
              </button>
              {sendMenuOpen && (
                <div ref={sendMenuRef} className="chat-send-menu wn-overlay wn-menu" role="menu" onPointerDown={(event) => event.stopPropagation()} style={menuPlacementStyle(sendPlacement)}>
                  {onSaveForLater && (
                    <button
                      className="chat-send-menu-item"
                      data-sends-words=""
                      onClick={() => { setSendMenuOpen(false); saveGate.send(); }}
                      disabled={!canSave}
                      {...dictationWaitProps(saveGate)}
                      type="button"
                      role="menuitem"
                      data-testid="save-for-later"
                      title={attachments.pending > 0 ? 'Wait for the pictures to upload' : 'Keep it above the box; it is sent only when you send it'}
                    >
                      {ICON_BOOKMARK}
                      <span>Save for later</span>
                    </button>
                  )}
                  {isStreaming && onInterruptSend && (
                    <button
                      className="chat-send-menu-item"
                      data-sends-words=""
                      onClick={handleInterruptSend}
                      disabled={!canSend}
                      {...dictationWaitProps(interruptGate)}
                      type="button"
                      role="menuitem"
                      title="Stop the running turn and send this message now"
                    >
                      <span aria-hidden="true" className="wn-glyph">{ICON_LIGHTNING}</span>
                      <span>Interrupt &amp; send</span>
                    </button>
                  )}
                  {onSendInSplit && (
                    <button
                      className="chat-send-menu-item"
                      data-sends-words=""
                      onClick={handleSendInSplit}
                      disabled={!canSend}
                      {...dictationWaitProps(sendGate)}
                      type="button"
                      role="menuitem"
                      data-testid="send-in-split"
                      title="Send, and keep what you are reading on top while the answer comes below"
                    >
                      {ICON_READ_SPLIT}
                      <span>Send in split view</span>
                    </button>
                  )}
                  {isStreaming && onStop && (
                    <button
                      className="chat-send-menu-item danger"
                      data-sends-words=""
                      data-stops-turn=""
                      onClick={handleStop}
                      type="button"
                      role="menuitem"
                      title="Stop the running turn"
                    >
                      <span className="wn-text-icon" aria-hidden="true">{ICON_STOP_FULL}</span>
                      <span>Stop turn</span>
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        )}
          </div>
          )}{/* .chat-input-controls */}
        </div>{/* .chat-input-box */}
      </div>
    </div>
  );
}
