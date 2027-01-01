/**
 * Tiptap-based WYSIWYG markdown editor for global notes.
 * Renders markdown live as you type (like Notion).
 * Markdown is the storage format — tiptap handles the rendering.
 * Supports pasting images from clipboard (uploaded to server).
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useEditor, EditorContent } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { Selection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import Placeholder from '@tiptap/extension-placeholder';
import Link from '@tiptap/extension-link';
import { Markdown } from 'tiptap-markdown';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';
import { isOfficeClipboardHtml } from '@/utils/html-to-markdown';
import { log } from '@/utils/log';
import { useOpenTask } from '@/hooks/useOpenTask';
import { TASK_PATH_PREFIX, taskIdOfPath } from '@/utils/task-path';
import { SlashCommandExtension } from './slash-commands/SlashCommandExtension';
import { SlashCommandPortal } from './slash-commands/SlashCommandPortal';
import type { SlashCommandState } from './slash-commands/types';
import type { WikiLinkState } from './wiki-link/WikiLinkExtension';
import { WikiLinkExtension, wikiLinkAt } from './wiki-link/WikiLinkExtension';
import { WikiLinkAutocomplete } from './wiki-link/WikiLinkAutocomplete';
import { isMenuPress } from './menu-press';
import { WikiLinkClickExtension, WIKI_LINK_REFRESH } from './wiki-link/WikiLinkClickExtension';
import { WikiLinkDisambiguation } from './wiki-link/WikiLinkDisambiguation';
import { drawnAsMissing } from './wiki-link/resolve-wiki-link';
import { useFollowWikiLink, type FollowLink } from './wiki-link/useFollowWikiLink';
import { fromOutside, redraw } from './extensions/outside-write';
import { tableExtensions } from './extensions/table-kit';
import { ListAutoJoin } from './extensions/list-auto-join';
import { EmptyAwareTaskItem } from './extensions/empty-task-item';
import { FenceCodeBlock } from './extensions/fence-code-block';
import { LiteralText } from './extensions/literal-text';
import { MarkdownCopy } from './extensions/markdown-copy';
import { KeysAtCaret } from './extensions/keys-at-caret';
import { FocusAtOnce } from './extensions/focus-at-once';
import { findListItemType, indentListItem, outdentListItem } from './extensions/list-indent';
import { imageFileOf, insertImageFile } from './image-insert';
import { normalizeForEditor } from './notes-content-preprocess';
import { TagNode } from './extensions/tag-node';
import { Callout } from './extensions/callout-node';
import { WikiEmbedNode } from './extensions/wiki-embed-node';
import { MathRender } from './extensions/math-render';
import { TagTrigger, tagAt } from './extensions/tag-trigger';
import type { TagTriggerState } from './extensions/tag-trigger';
import { ResolvedImage } from './extensions/resolved-image';
import { ImageClipboard } from './extensions/image-clipboard';
import { ImageKeys } from './extensions/image-keys';
import type { ResolvedImageStorage } from './extensions/resolved-image';
import { NotesBubbleMenu } from './NotesBubbleMenu';
import { TagAutocomplete } from './TagAutocomplete';
import { EditorMic } from '@/components/common/EditorMic';
import { NoteZoom } from './NoteZoom';
import { useImageZoom } from './image-zoom';
import type { TagSuggestion } from './TagAutocomplete';
import type { NoteListItem, NotesList } from '@/api/notes-v2';
import { NO_NOTES_LIST_YET } from '@/stores/notes-corpus-store';
import type { Task } from '@open-walnut/core';
import { openExternalLink, openInDefaultBrowser } from '@/plugins/link-handlers';
import { loadsAs, sameSource, setSource } from './editor-keep-source';
import { replaceDocument } from './editor-merge';
import { focusWhenLaidOut } from '@/utils/focus-when-laid-out';
import { dropFocus } from '@/utils/composer-caret-keep';
import './notes-editor.css';
import './editor-mic.css';

interface NotesEditorProps {
  content: string;
  /**
   * Read only (the phone's default for a note, spec 4.7 Notes): no caret, no
   * keyboard, no bubble menu; links still open on one tap and text still
   * selects for copy. Flipping it back focuses the end of the note.
   */
  readOnly?: boolean;
  onDirty: (editor: Editor) => void;
  placeholder?: string;
  className?: string;
  /** Auto-focus when mounted, or when no longer `ahead`. */
  autoFocus?: boolean;
  /** Mounted before the note it will hold (useEditorAhead): it takes no focus and hands itself to no one yet. */
  ahead?: boolean;
  /** What the page find's bar calls this text (utils/find-doc.ts). */
  findLabel?: string;
  /** Tasks for slash command /task search */
  tasks?: Task[];
  /** Currently focused task ID — pinned at top of search results */
  focusedTaskId?: string;
  /** Enable wiki link [[ ]] support */
  enableWikiLinks?: boolean;
  /** Available notes for wiki link autocomplete */
  wikiLinkNotes?: NotesList;
  /** A link was drawn as missing: the owner of the notes list may look again (it can lag a bulk write). */
  onWikiLinkMissing?: () => void;
  /** A name was chosen (a link pressed, a new note picked) that the notes list cannot answer for: its owner gets one that can, now. */
  onWikiLinkUnknown?: () => void;
  /** Called when a wiki link is clicked */
  onWikiLinkClick?: FollowLink;
  /**
   * Enable the selection format toolbar (bubble menu). Off by default so the
   * compact home-popup surface can opt out.
   */
  enableBlockTools?: boolean;
  /**
   * Adds an "Ask about this" action to the bubble menu (the Files panel's
   * quote-to-ask). Receives the selected plain text. Notes surfaces leave it
   * unset. Requires enableBlockTools.
   */
  onAskSelection?: (text: string) => void;
  /** The bubble menu's `Ask here` (a question answered beside the passage). */
  onAskHere?: (range: Range) => void;
  /** `Comment` in the bubble menu: a doc comment on the selection (the Files tab). */
  onComment?: (range: Range, text: string) => void;
  /**
   * A drag never moves or drops text (the Files tab, where a selection is for Ask here and
   * Comment and every edit saves at once: 2026-11-09 review, a drag inside a selection moved
   * it). Dropped image files still upload. Notes leave it off: there a drag is a move.
   */
  noDragEdits?: boolean;
  /** Frequency-ranked vault tags for #tag autocomplete (from GET /tags; empty = manual typing). */
  tagSuggestions?: TagSuggestion[];
  /**
   * Vault-relative path of the note being edited (e.g. `Areas/x/Foo.md`). When
   * set, pasted/dropped images are saved INTO THE VAULT (an `_attachment/`
   * folder beside the note) and inserted as Obsidian `![[...]]` embeds — so the
   * markdown on disk stays portable. Absent (task/memory/global surfaces) →
   * images fall back to the chat image store (`/api/images`) as before.
   */
  attachmentNotePath?: string;
  /** No image goes in (a locked note: an image would be stored unencrypted, docs/reference/locked-notes.md). */
  noImages?: boolean;
  /**
   * Directory the edited file lives in (e.g. `/home/dev/repo/designs`). Set it
   * and a relative markdown image (`![alt](diagram.png)`) RENDERS through
   * `/api/local-image` instead of resolving against the SPA origin and drawing a
   * broken-image box. The document model is untouched — the saved markdown keeps
   * the path the author typed (see extensions/resolved-image.ts).
   *
   * Unset ⇒ a relative image resolves beside the vault note (attachmentNotePath),
   * or stays as authored when there is no note either.
   */
  imageBaseDir?: string;
  /** Remote exec host that owns `imageBaseDir`; forwarded as `&host=`. */
  imageHost?: string;
  /** Reload generation for image URLs (`&r=`) — see ResolveImageSrcContext.version. */
  imageVersion?: string | number;
  /**
   * Hands the live TipTap instance to the host (null again on teardown) so
   * chrome that lives OUTSIDE the scroll area — the shell's format toolbar —
   * can drive it. The editor is built once per mount, so this fires once.
   */
  onEditorReady?: (editor: Editor | null) => void;
  /**
   * The composer's mic at the editor's bottom-right corner (on by default for an
   * editable editor; never shown read only). Dictated words go through editor
   * transactions, so every host's save path takes them like typed text.
   */
  dictation?: boolean;
}

/**
 * TaskList with tight attribute — fixes extra blank lines between checklist items.
 * MarkdownTightLists (from tiptap-markdown) only patches bulletList/orderedList
 * but misses taskList, so we replicate the same tight-attribute logic here.
 */
const TightTaskList = TaskList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      tight: {
        default: true,
        // Always tight — task lists should never have blank lines between items.
        // The original check `!element.querySelector('p')` returned false for
        // "loose" lists (markdown with blank lines between items), setting tight=false
        // and causing prosemirror-markdown to re-insert blank lines on every save.
        parseHTML: () => true,
        renderHTML: attributes => ({
          'data-tight': attributes.tight ? 'true' : null,
        }),
      },
    };
  },
});

/**
 * Extract relative task path from href — handles both "/tasks/ID" and
 * "http://localhost:3456/tasks/ID" (browser resolves relative→absolute on paste).
 */
function extractTaskPath(href: string): string | null {
  if (href.startsWith(TASK_PATH_PREFIX)) return href;
  // An absolute link counts only on this app's own origin: `https://github.com/x/tasks/12` is not one.
  try {
    const url = new URL(href);
    if (typeof window !== 'undefined' && url.origin === window.location.origin && url.pathname.startsWith(TASK_PATH_PREFIX)) {
      return url.pathname + url.search + url.hash;
    }
  } catch { /* not a URL */ }
  return null;
}

/** Link extension: adds class="task-link" to /tasks/ hrefs, strips target for internal links */
const TaskAwareLink = Link.extend({
  renderHTML({ HTMLAttributes }) {
    const href = HTMLAttributes.href || '';
    const taskPath = extractTaskPath(href);
    if (!taskPath) {
      // External link — force new-tab open with noopener/noreferrer
      return ['a', { ...HTMLAttributes, target: '_blank', rel: 'noopener noreferrer nofollow' }, 0];
    }
    // Normalize to relative path + strip target/rel — we handle navigation ourselves
    // data-task-id is how every task-link reader (useTaskLinkClickFallback included) finds the task.
    const taskId = taskIdOfPath(taskPath);
    const attrs: Record<string, unknown> = { ...HTMLAttributes, href: taskPath, class: 'task-link', ...(taskId ? { 'data-task-id': taskId } : {}) };
    delete attrs.target;
    delete attrs.rel;
    return ['a', attrs, 0];
  },
});

/** Check if a string is a safe HTTP(S) URL — rejects javascript:, data:, file:, etc. */
function isUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** An empty note's prompt: start writing, nothing about formats (plain text is fine; 2026-11-21 words audit). */
export const NOTES_PLACEHOLDER = 'Start writing…';

export function NotesEditor({ content, readOnly = false, onDirty, placeholder, className, autoFocus, ahead = false, findLabel = 'Find in document', tasks, focusedTaskId, enableWikiLinks, wikiLinkNotes, onWikiLinkMissing, onWikiLinkUnknown, onWikiLinkClick, enableBlockTools, onAskSelection, onAskHere, onComment, noDragEdits = false, tagSuggestions, attachmentNotePath, noImages = false, imageBaseDir, imageHost, imageVersion, onEditorReady, dictation = true }: NotesEditorProps) {
  const isExternalUpdate = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  /**
   * Tracks whether this editor instance was the source of recent changes.
   * Set true on user edit (onUpdate), checked/reset in the sync effect.
   * Prevents the save-sync loop: after this editor saves, the content prop
   * updates but setContent() is skipped since we already have correct content.
   */
  const isSourceRef = useRef(false);
  /** The person pressed a key or wrote in this editor. */
  const typedInRef = useRef(false);
  const [slashState, setSlashState] = useState<SlashCommandState & { atBlockStart?: boolean }>({ phase: 'closed' });
  const [wikiLinkState, setWikiLinkState] = useState<WikiLinkState>({ phase: 'closed' });
  const [tagState, setTagState] = useState<TagTriggerState>({ phase: 'closed' });
  /**
   * When a clicked bare `[[Title]]` resolves to MORE THAN ONE note, hold the
   * candidates so the disambiguation picker can render (§2.2 ambiguous edge).
   */
  const [disambig, setDisambig] = useState<{ target: string; candidates: NoteListItem[] } | null>(null);
  // Stable, so ProseMirror's handleClick (built once) can hold it directly.
  const openTask = useOpenTask();
  // A ref so the wiki-link plugin (built once) always sees the latest note list.
  const notesList = wikiLinkNotes ?? NO_NOTES_LIST_YET;
  const notesListRef = useRef(notesList);
  notesListRef.current = notesList;

  /**
   * A clicked wiki-link target opens its note, or a disambiguation picker for the ambiguous
   * (same-name) case. The id is display-only here; navigation is by `path` and the id NEVER
   * appears in link text (§2.2/§3.5).
   */
  const handleWikiLinkNavigate = useFollowWikiLink({
    list: notesList,
    navigate: onWikiLinkClick,
    onAmbiguous: useCallback((target: string, candidates: NoteListItem[]) => setDisambig({ target, candidates }), []),
    onUnknown: onWikiLinkUnknown,
  });

  // A link whose note is not in the vault is drawn as missing. Unknown (null) while the notes list
  // cannot say so (not loaded, or the notes are being indexed), and for a link to a file that is not
  // a note.
  const onWikiLinkMissingRef = useRef(onWikiLinkMissing);
  onWikiLinkMissingRef.current = onWikiLinkMissing;
  const isMissingLink = useLeanCallback((target: string): boolean | null => {
    const bare = target.replace(/#.*$/, '').trim();
    if (!bare || /\.(?!md$)[A-Za-z0-9]{1,5}$/i.test(bare)) return null;
    const missing = drawnAsMissing(target, notesListRef.current);
    // A list from before the server's scan is asked for again when that has ended.
    if (missing && !notesListRef.current.unfinished) onWikiLinkMissingRef.current?.();
    return missing;
  }, []);

  // Ref so the paste/drop closures (built once) always see the current path.
  const attachmentNotePathRef = useRef(attachmentNotePath);
  attachmentNotePathRef.current = attachmentNotePath;

  // Paste / drop share the toolbar's upload path (image-insert.ts); the vault
  // vs. chat-store routing is decided by the current attachment path.
  const noImagesRef = useRef(noImages);
  noImagesRef.current = noImages;
  const handleImageUpload = useCallback((file: File, editor: Editor) => {
    if (noImagesRef.current) return; // the paste or drop is taken, and nothing goes in
    insertImageFile(file, editor, attachmentNotePathRef.current);
  }, []);

  const editor = useEditor({
    editable: !readOnly,
    extensions: [
      StarterKit.configure({
        // Disable built-in link — we use TaskAwareLink with custom renderHTML
        link: false,
        // Replaced by FenceCodeBlock: ``` converts on the third backtick.
        codeBlock: false,
        // Replaced by LiteralText: `<`/`>` in prose save and copy verbatim.
        text: false,
      }),
      LiteralText,
      FenceCodeBlock,
      TightTaskList,
      // Merge adjacent same-type lists eagerly — markdown can't express the
      // split, so the editor must not show one (numbering restarting at 1).
      ListAutoJoin,
      // Empty-aware so a bare `- [ ]` orphan checkbox round-trips byte-clean
      // (see empty-task-item.ts + notes-content-preprocess.ts).
      EmptyAwareTaskItem.configure({
        nested: true,
      }),
      Placeholder.configure({
        placeholder: placeholder ?? NOTES_PLACEHOLDER,
      }),
      // Every surface paints images through ResolvedImage: a relative
      // `![](diagram.png)` resolves against the file's directory (Files panel,
      // imageBaseDir) or beside the vault note (attachmentNotePath) when
      // PAINTING it, never in the doc model.
      ResolvedImage.configure({
        inline: true,
        allowBase64: true,
        baseDir: imageBaseDir,
        host: imageHost,
        notePath: imageBaseDir ? undefined : attachmentNotePath,
        version: imageVersion,
      }),
      ImageClipboard,
      ImageKeys,
      Markdown.configure({
        html: true, // needed for <img> tags in markdown
        transformPastedText: true,
        // Copy-as-markdown is MarkdownCopy's: the shipped one serializes the
        // open ancestors too, so words picked inside a table cell copied as a
        // one-cell table.
        transformCopiedText: false,
      }),
      MarkdownCopy,
      KeysAtCaret,
      FocusAtOnce,
      TaskAwareLink.configure({
        openOnClick: false, // we handle clicks ourselves (task-link SPA routing + external new-tab)
        autolink: true, // auto-detect typed URLs as links
        linkOnPaste: true, // pasted URLs become links (including wrap-selection)
        defaultProtocol: 'https',
        HTMLAttributes: {
          target: '_blank',
          rel: 'noopener noreferrer nofollow',
        },
      }),
      SlashCommandExtension.configure({
        onStateChange: setSlashState,
      }),
      // Notion block nodes — tables (owned GFM serializer), #tag chip, callout.
      ...tableExtensions,
      TagNode,
      Callout,
      // $`latex`$ and ```math blocks typeset with KaTeX (loaded on first use). Decorations
      // only: the document and the saved markdown keep the plain source.
      MathRender,
      TagTrigger.configure({
        onStateChange: setTagState,
      }),
      ...(enableWikiLinks ? [
        WikiLinkExtension.configure({
          onStateChange: setWikiLinkState,
        }),
        // Render [[Title]] as a clickable inline link; click → id-keyed resolve
        // + navigate (or disambiguation picker). No extra node — disk bytes stay
        // plain [[Title]], so the byte-clean round-trip is untouched (§3.5).
        WikiLinkClickExtension.configure({
          onLinkClick: handleWikiLinkNavigate,
          isMissing: isMissingLink,
        }),
        // Render ![[attachment]] embeds inline (image / PDF / click-card). Atom
        // inline node with a literal-write serialize + a parse rule registered
        // before markdown-it's image rule, so disk bytes stay `![[...]]`
        // (byte-clean round-trip — see wiki-embed-node.ts).
        WikiEmbedNode,
      ] : []),
    ],
    content: normalizeForEditor(entityRefsToMarkdownLinks(content)),
    onBeforeCreate: ({ editor: made }) => setSource(made, content),
    // Never tiptap's own focus-at-create option: it focuses once, a tick after mount, and the editor may have no
    // box yet then (the focus lands nowhere). The effect below focuses it once it is laid out.
    autofocus: false,
    onUpdate: ({ editor, transaction }) => {
      if (isExternalUpdate.current) return;
      // `setEditable` (a phone's Edit / Done) emits an update with no change to the document.
      if (!transaction.docChanged) return;
      // A change made while the editor is still being created (tiptap emits `create` a tick
      // after the view mounts) is its own normalization of the loaded text, never the user's
      // edit. Counting it saved the editor's re-serialization on mere open: a mail task's
      // `<sender@host>` came back as a mailto link or `&lt;…&gt;`, and the old task page sat on
      // "Saving..." (2026-11-02).
      // Unless a key came first: a busy page takes one before that tick, and its letter was then shown and
      // never saved (2026-12-29, a note just made).
      if (!editor.isInitialized && !typedInRef.current) return;
      // Mark this editor as the source — prevents save-sync loop
      isSourceRef.current = true;
      onDirty(editor);
    },
    editorProps: {
      handleDOMEvents: {
        // ProseMirror's own key fallback preventDefaults every Escape it sees, so a sheet
        // around the editor (the Files full screen) read it as taken and stayed open. The
        // editor binds nothing to Escape: let it go on untouched, as CodeMirror does.
        keydown: (_view, event) => event.key === 'Escape' && !event.isComposing,
        beforeinput: () => { typedInRef.current = true; return false; },
        ...(noDragEdits ? {
          // No text leaves the doc by a drag: the press makes a new selection instead.
          dragstart: (_view: unknown, event: DragEvent) => { event.preventDefault(); return true; },
        } : {}),
      },
      // Intercept clicks on anchors at the ProseMirror level
      handleClick: (view, pos, event) => {
        if (isMenuPress(event)) return false;
        const target = event.target as HTMLElement;
        const anchor = target.closest('a');
        const href = anchor?.getAttribute('href');
        const taskPath = href ? extractTaskPath(href) : null;
        if (taskPath) {
          event.preventDefault();
          const taskId = taskIdOfPath(taskPath);
          if (taskId) openTask(taskId);
          return true; // tell ProseMirror we handled it
        }
        // External link (openOnClick is disabled so we do it manually): the plugin that
        // handles it, else a new tab. ProseMirror acts on mouseup, before the document's
        // click capture, which skips editable links for this reason.
        if (href && isUrl(href)) {
          // A modifier or middle click is the user asking for the browser, as everywhere else. In a
          // read-only note the link is live and the browser opens it by itself.
          const browser = event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
          if (browser && !view.editable) return false;
          event.preventDefault();
          if (browser) openInDefaultBrowser(href);
          else openExternalLink(href);
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        // Excel/Word/PowerPoint put a picture of the selection on the clipboard
        // next to the real HTML, so the image branch below would upload a
        // screenshot of the cells. Let ProseMirror take the HTML instead.
        const fromOffice = isOfficeClipboardHtml(event.clipboardData?.getData('text/html'));
        // Image paste (takes priority over URL detection)
        const file = fromOffice ? null : imageFileOf(event.clipboardData);
        if (file && editorRef.current) {
          event.preventDefault();
          handleImageUpload(file, editorRef.current);
          return true;
        }
        // Paste text containing entity refs → convert to markdown links
        // (URL auto-linking on paste is handled natively by TaskAwareLink's linkOnPaste)
        {
          const clipText = event.clipboardData?.getData('text/plain') ?? '';
          if ((clipText.includes('<task-ref') || clipText.includes('<session-ref')) && editorRef.current) {
            event.preventDefault();
            const converted = entityRefsToMarkdownLinks(clipText);
            editorRef.current.commands.insertContent(converted);
            return true;
          }
        }
        return false;
      },
      handleDrop: (view, event) => {
        const files = event.dataTransfer?.files;
        if (!files?.length) {
          // Dropped text, from the doc or outside it, is not an edit here (noDragEdits).
          if (noDragEdits) { event.preventDefault(); return true; }
          return false;
        }
        for (const file of files) {
          if (file.type.startsWith('image/')) {
            event.preventDefault();
            if (editorRef.current) {
              handleImageUpload(file, editorRef.current);
            }
            return true;
          }
        }
        return false;
      },
      // ArrowUp/Down fix + per-line Tab indent
      handleKeyDown: (_view, event) => {
        typedInRef.current = true; // before any key's own handler
        // Fix ArrowUp skipping nested children of previous sibling.
        // Browser jumps from item 4 to item 1, skipping nested items 2-3.
        if (event.key === 'ArrowUp' && editorRef.current) {
          if (!_view.endOfTextblock('up')) return false;
          const { state } = _view;
          const { $from } = state.selection;
          let liDepth = 0;
          for (let d = $from.depth; d > 0; d--) {
            const n = $from.node(d).type.name;
            if (n === 'taskItem' || n === 'listItem') { liDepth = d; break; }
          }
          if (!liDepth) return false;
          const listDepth = liDepth - 1;
          const itemIdx = $from.index(listDepth);
          if (itemIdx === 0) return false;
          // Check if previous sibling has nested list children
          const prevItem = $from.node(listDepth).child(itemIdx - 1);
          let hasNested = false;
          for (let i = prevItem.childCount - 1; i >= 0; i--) {
            const t = prevItem.child(i).type.name;
            if (t === 'taskList' || t === 'bulletList' || t === 'orderedList') {
              hasNested = true; break;
            }
          }
          if (!hasNested) return false;
          // Move to end of last nested child instead of skipping to parent
          const itemStart = $from.before(liDepth);
          const sel = Selection.near(state.doc.resolve(Math.max(0, itemStart - 1)), -1);
          if (sel && sel.from < itemStart) {
            _view.dispatch(state.tr.setSelection(sel).scrollIntoView());
            return true;
          }
          return false;
        }

        if (event.key !== 'Tab') return false;
        const { $from } = _view.state.selection;
        // Tab-precedence (§6): inside a table, let the table extension's keymap
        // claim Tab/Shift+Tab for cell navigation. Outside a table, the existing
        // list-indent logic below is untouched.
        for (let d = $from.depth; d > 0; d--) {
          const n = $from.node(d).type.name;
          if (n === 'table' || n === 'tableCell' || n === 'tableHeader') return false;
        }
        if (!editorRef.current) return false;
        const listItemType = findListItemType(editorRef.current);
        if (!listItemType) {
          // Tab trap outside lists: never move focus out of the editor.
          // (Slash-menu / tag / wiki-link popups grab Tab at the document
          // capture phase with stopPropagation, so they never reach here.)
          event.preventDefault();
          if (!event.shiftKey) {
            // insertText via a raw transaction, NOT commands.insertContent('\t')
            // — the latter parses its string arg as HTML, where '\t' is
            // collapsible whitespace and gets dropped.
            _view.dispatch(_view.state.tr.insertText('\t').scrollIntoView());
          }
          return true;
        }
        event.preventDefault();
        if (event.shiftKey) outdentListItem(editorRef.current, listItemType);
        else indentListItem(editorRef.current, listItemType);
        return true;
      },
    },
  });

  // Keep editorRef in sync
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // An editor made to take the caret gets it once it has a box (utils/focus-when-laid-out.ts), at
  // the start: 'end' scrolls every opened note to its bottom (user-reported). Only when it is made, or taken.
  const autoFocusAtStart = useRef(autoFocus);
  if (ahead) autoFocusAtStart.current = autoFocus;
  useEffect(() => {
    if (!editor || editor.isDestroyed || ahead || !autoFocusAtStart.current) return;
    return focusWhenLaidOut(editor.view.dom as HTMLElement, () => { if (!editor.isDestroyed) editor.commands.focus('start'); });
  }, [editor, ahead]);

  // The notes list came or changed: links are drawn again, so a missing one shows as missing.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    redraw(editor.view, (tr) => tr.setMeta(WIKI_LINK_REFRESH, true));
  }, [editor, wikiLinkNotes]);

  // Read only <-> editable without remounting (the phone's Edit / Done). Going
  // editable puts the caret at the end, which raises the keyboard.
  const wasReadOnly = useRef(readOnly);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.isEditable === !readOnly) { wasReadOnly.current = readOnly; return; }
    fromOutside(editor.view, () => editor.setEditable(!readOnly));
    if (wasReadOnly.current && !readOnly) editor.commands.focus('end');
    if (readOnly) dropFocus(editor.view.dom as HTMLElement);
    wasReadOnly.current = readOnly;
  }, [editor, readOnly]);

  // Latest callback without re-running the hand-off effect on every render.
  const onEditorReadyRef = useRef(onEditorReady);
  onEditorReadyRef.current = onEditorReady;
  useEffect(() => {
    if (!editor || ahead) return;
    onEditorReadyRef.current?.(editor);
    return () => { onEditorReadyRef.current?.(null); };
  }, [editor, ahead]);

  // Tell the ![[embed]] NodeView which note it is rendering inside, so it can
  // send `?note=` and let the server break duplicate-filename ties by proximity
  // (the same image name lives in many `_attachment/` folders in a real vault).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const storage = editor.storage.wikiEmbed;
    if (storage) storage.notePath = attachmentNotePath || '';
  }, [editor, attachmentNotePath]);

  // Same shape for the image base dir: the editor is built ONCE (useEditor with
  // no deps, and setOptions never rebuilds the extension manager), so a later
  // imageBaseDir/imageHost can only reach renderHTML through storage. A mutation
  // is also the only safe channel — re-creating the editor to re-configure the
  // extension would reseed from the mount-time content and yank the caret to
  // line 1 mid-typing. Already-painted
  // images keep their src until ProseMirror re-renders them; that's fine because
  // the Files panel remounts on a path change (its `key` carries filePath), so
  // this channel only has to cover a value that arrives late.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const storage: ResolvedImageStorage | undefined = editor.storage.image;
    if (storage && 'baseDir' in storage) {
      storage.baseDir = imageBaseDir;
      storage.host = imageHost;
      storage.notePath = imageBaseDir ? undefined : attachmentNotePath;
      storage.version = imageVersion;
    }
  }, [editor, imageBaseDir, imageHost, imageVersion, attachmentNotePath]);

  // A note's pictures open large (rules in image-zoom.ts).
  const { zoomed, closeZoom } = useImageZoom(editor, readOnly);

  // Sync external content changes (e.g. initial load, popup↔inline sync).
  // Uses isSourceRef to break the save-sync loop: when THIS editor was the
  // source of the save, skip setContent() — the editor already has correct content.
  // Only apply setContent() for genuine external changes (initial load, other editor saved).
  useEffect(() => {
    if (!editor) return;
    // A destroyed editor has already torn down `storage`, so reading
    // `storage.markdown.getMarkdown()` below would throw a render-killing
    // TypeError. This effect CAN run against a dead editor: `content` changing in
    // the same commit that unmounts the editor (the todo panel's Notes tab being
    // switched away while a save settles) fires it after `destroy()`. There's
    // nothing to sync into an editor that's gone.
    if (editor.isDestroyed) return;

    // This editor was the source of changes — the content update came from
    // our own save. Editor already has correct content, skip setContent().
    if (isSourceRef.current) {
      isSourceRef.current = false;
      return;
    }

    const currentMd = editor.storage.markdown.getMarkdown();
    const preprocessed = entityRefsToMarkdownLinks(content);
    // Saves keep the note's own bytes (markdownKeepingSource), so `content` after a
    // save is usually not the serializer's spelling of the same document. Reloading
    // it would only reset the doc under the caret: skip when it loads as this doc.
    if (currentMd !== preprocessed && !loadsAs(editor, content, currentMd)) {
      log.info('notes', 'external content sync applied', {
        currentLen: currentMd.length, newLen: preprocessed.length,
      });

      // Save scroll position before replacing doc
      const scrollEl = editor.view.dom.closest('.global-notes-body, .notes-popup-body') as HTMLElement | null;
      const savedScroll = scrollEl?.scrollTop ?? 0;

      isExternalUpdate.current = true;
      replaceDocument(editor, content);
      isExternalUpdate.current = false;

      // Restore scroll after DOM update
      if (scrollEl) {
        requestAnimationFrame(() => { scrollEl.scrollTop = savedScroll; });
      }
    } else sameSource(editor, content);
  }, [content, editor]);

  // Cleanup
  useEffect(() => {
    return () => {
      editor?.destroy();
    };
  }, [editor]);

  const handleSlashClose = useCallback(() => {
    setSlashState({ phase: 'closed' });
  }, []);

  const handleTagClose = useCallback(() => {
    setTagState({ phase: 'closed' });
  }, []);

  // Insert a #tag atomic node, replacing the typed `#query` range.
  const handleTagSelect = useCallback((slug: string) => {
    if (!editor) return;
    const now = tagAt(editor.state);
    if (!now) { handleTagClose(); return; }
    editor
      .chain()
      .focus()
      .deleteRange(now.range)
      .insertContent([{ type: 'tag', attrs: { name: slug } }, { type: 'text', text: ' ' }])
      .run();
    handleTagClose();
  }, [editor, handleTagClose]);

  const handleWikiLinkClose = useCallback(() => {
    setWikiLinkState({ phase: 'closed' });
  }, []);

  const handleWikiLinkSelect = useCallback((note: NoteListItem) => {
    if (!editor) return;
    const now = wikiLinkAt(editor.state);
    if (!now) { handleWikiLinkClose(); return; }

    // Obsidian-native authoring (§2.2/§3.5): insert the bare [[Title]] form, but
    // when the chosen note shares a basename with another note, insert the
    // PATH form [[folder/Title]] so the link is unambiguous (still 100%
    // Obsidian-portable). NEVER write an id into link text.
    const { notes } = notesListRef.current;
    const sameName = notes.filter(
      (n) => n.name.toLowerCase() === note.name.toLowerCase(),
    );
    const linkText = sameName.length > 1
      ? note.path.replace(/\.md$/i, '')   // path form disambiguates
      : note.name;                        // bare title is unambiguous

    editor
      .chain()
      .focus()
      .deleteRange(now.range)
      .insertContent(`[[${linkText}]] `)
      .run();
    handleWikiLinkClose();
  }, [editor, handleWikiLinkClose]);

  const handleWikiLinkCreate = useCallback((name: string) => {
    if (!editor) return;
    const now = wikiLinkAt(editor.state);
    if (!now) { handleWikiLinkClose(); return; }

    editor
      .chain()
      .focus()
      .deleteRange(now.range)
      .insertContent(`[[${name}]] `)
      .run();
    handleWikiLinkClose();
    // Navigate to the new note
    handleWikiLinkNavigate(name);
  }, [editor, handleWikiLinkClose, handleWikiLinkNavigate]);

  return (
    <>
      <EditorContent
        editor={editor}
        // note-body: the note's own text (its inline links are prose, not controls).
        className={`notes-editor note-body ${className ?? ''}`}
        // The page find searches a note's words, editable as they are (utils/find-doc.ts).
        data-find-doc=""
        data-find-label={findLabel}
      />
      {zoomed && <NoteZoom src={zoomed.src} alt={zoomed.alt} caption={zoomed.alt} onClose={closeZoom} />}
      {editor && dictation && !readOnly && (
        <div className="editor-mic-dock" data-find-skip="">
          <EditorMic editor={editor} />
        </div>
      )}
      {/* Selection format toolbar (opt-in per surface). */}
      {editor && enableBlockTools && !readOnly && <NotesBubbleMenu editor={editor} onAsk={onAskSelection} onAskHere={onAskHere} onComment={onComment} />}
      {editor && slashState.phase !== 'closed' && (
        <SlashCommandPortal
          editor={editor}
          state={slashState}
          tasks={tasks}
          focusedTaskId={focusedTaskId}
          wikiLinkNotes={notesList}
          onWikiLinkUnknown={onWikiLinkUnknown}
          onClose={handleSlashClose}
        />
      )}
      {editor && tagState.phase === 'searching' && (
        <TagAutocomplete
          editor={editor}
          state={tagState}
          tags={tagSuggestions ?? []}
          onClose={handleTagClose}
          onSelect={handleTagSelect}
        />
      )}
      {editor && wikiLinkState.phase === 'searching' && enableWikiLinks && wikiLinkNotes && (
        <WikiLinkAutocomplete
          editor={editor}
          state={wikiLinkState}
          list={wikiLinkNotes}
          onClose={handleWikiLinkClose}
          onSelect={handleWikiLinkSelect}
          onCreateNew={handleWikiLinkCreate}
        />
      )}
      {disambig && (
        <WikiLinkDisambiguation
          target={disambig.target}
          candidates={disambig.candidates}
          onPick={(note) => {
            setDisambig(null);
            onWikiLinkClick?.(note.path);
          }}
          onClose={() => setDisambig(null)}
        />
      )}
    </>
  );
}
