import { useState, useEffect, useRef, useCallback } from 'react';
import type { Editor } from '@tiptap/core';
import { markdownKeepingSource } from '@/components/notes/editor-keep-source';
import { keepSavingOver, movedText, stopSaving, unsavedText } from '@/api/keep-saving';
import { WriteSuperseded } from '@/api/write-retry';
import { besideOf, dropHeld, heldDraft, holdOver, keepBeside, onFieldText, setHeld } from '@/hooks/useNoteGone';
import { dropCopy, keepCopy, keepCopyIfSlow } from '@/components/notes/unsaved-copies';
import type { PendingExternalChange } from '@/hooks/useNoteContent';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { showInEditor } from '@/components/notes/editor-merge';
import { threeWayMerge } from '@open-walnut/three-way-merge';
import { log } from '@/utils/log';
import { untilComposed } from '@/utils/until-composed';

/** The field's saves share one key: a newer text takes the place of an older one still being tried. */
const saveKey = (key: string | null) => (key === null ? null : `field:${key}`);
/** What the server has not taken of a field has one copy too (unsaved-copies.ts), whichever visit sent it. */
const copyOf = (field: string): string => `save:${field}`;

/** A version of the field on disk. */
interface Version { text: string; hash: string | undefined }
/** One that came while a word was composed; `md`: the text a refused save carried. */
interface Arrival { now: Version; md?: string }

/**
 * useFieldContent — a save/load adapter that lets ANY flat markdown field (a task
 * description/note, a memory .md file) drive the shared MarkdownEditorPanel with
 * the same {content, onEditorUpdate, saveStatus} contract that useNoteContent
 * exposes for vault notes.
 *
 * Unlike useNoteContent it has NO frontmatter handling. Save is debounced
 * autosave (matches /notes), replacing the old manual Edit/Save button flow.
 *
 * OPTIMISTIC LOCK (`opts.contentHash`): a field is ALSO written somewhere else (a memory .md file
 * from the Files panel, a task's note by an agent), so last-write-wins is not safe: the loser of the
 * race is a change this editor never showed. The hash of the text the caller loaded rides every write
 * and the server answers 409 on a mismatch. A 409 that carries the text there now (a task's fields) is
 * merged at once; else `opts.onConflict` is called so the page can re-read.
 *
 * CHANGED ELSEWHERE while text here is unsaved: `initial` comes in new, and the two are merged
 * three ways and saved. The same lines changed: the text stays in the editor, held
 * (useNoteGone.ts: leaving the field or reloading keeps it) with a banner, and nothing is sent
 * until a later edit merges or he loads the latest (his text is then in a note of its own). A save refused after the field closed is held too.
 *
 * @param key      stable identity of the field (taskId+':desc', memory path…). A
 *                 change re-loads. Null = nothing to edit (renders nothing).
 * @param initial  the current value (caller already has it loaded). Re-seeds when
 *                 `key` changes; ignored while the user has unsaved local edits.
 * @param save     persists the new body. May take the lock token and return the
 *                 next one.
 */
export function useFieldContent(
  key: string | null,
  initial: string,
  save: (body: string, expectedHash?: string) => Promise<{ contentHash?: string } | unknown>,
  opts: {
    /** Lock token of `initial`. Absent ⇒ last-write-wins. */
    contentHash?: string | null;
    /** The write was refused because the file moved under us — re-read upstream. */
    onConflict?: () => void;
  } = {},
): {
  content: string | null;
  saveStatus: 'saved' | 'saving' | 'error' | 'idle';
  onEditorUpdate: (editor: Editor) => void;
  /** Text held because the same lines changed elsewhere: its banner (ReloadBanner). */
  pendingExternal: PendingExternalChange | null;
  /** The banner's button: show the latest; the held text goes in a note of its own, which the banner then names. */
  applyExternalChange: () => void;
} {
  // A text of this field still on its way to the server (it was closed during a restart) shows again.
  const [content, setContent] = useState<string | null>(key ? unsavedText(saveKey(key)) ?? initial : null);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | 'idle'>('idle');
  const [pendingExternal, setPendingExternal] = useState<PendingExternalChange | null>(null);
  const pendingRef = useRef<PendingExternalChange | null>(null);
  /** The note the text "Load latest" took out went to. Nothing waits on it: apart from pendingExternal. */
  const [kept, setKept] = useState<PendingExternalChange | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const keyRef = useRef(key);
  const goneRef = useRef(false);
  const savedRef = useRef<string>(initial); // last value we persisted / loaded
  /** Lock token for what is on disk: the caller's on load, ours after a write. */
  const hashRef = useRef<string | undefined>(opts.contentHash ?? undefined);
  /** Every text of this editor sent for this field: what is typed now contains it, so met again it is no one else's change. */
  const sentRef = useRef(new Set<string>());
  /** Versions this editor was already past: one that comes in as `initial` is a late read, not a change. */
  const pastRef = useRef(new Set<string>());
  /** The text shown is one an earlier visit left, still on its way: the first edit takes it back. */
  const earlierRef = useRef(false);
  /** Counts the sends: only the newest says what the field's state is. */
  const sendSeqRef = useRef(0);
  const onConflictRef = useRef(opts.onConflict);
  onConflictRef.current = opts.onConflict;
  /** The caller's newest value. */
  const latestRef = useRef({ text: initial, hash: opts.contentHash ?? undefined });
  latestRef.current = { text: initial, hash: opts.contentHash ?? undefined };
  /** The version the banner asks about: a refused save can bring one newer than the caller's. */
  const theirsRef = useRef<Version | null>(null);

  const DEBOUNCE_MS = 500;

  const showPending = (next: PendingExternalChange | null) => { pendingRef.current = next; setPendingExternal(next); };
  /**
   * Show text that did not come from the editor. In the editor at once: its own content sync skips one
   * change after an edit of the person's, and the text it then kept was saved over this one. It is no
   * edit: the editor reports none, and nothing is saved.
   */
  const show = (text: string | null) => {
    const ed = editorRef.current;
    if (text !== null && ed && !ed.isDestroyed) showInEditor(ed, text);
    setContent(text);
  };
  /** What is typed is an edit of this version from now on. */
  const moveTo = (text: string, hash: string | undefined) => {
    if (hashRef.current) pastRef.current.add(hashRef.current);
    if (hash) pastRef.current.delete(hash);
    savedRef.current = text;
    hashRef.current = hash;
  };
  /** The editor's text now, or null when none can say. */
  const editorText = (): string | null => {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return null;
    try { return markdownKeepingSource(ed, savedRef.current); } catch { return null; }
  };

  /** Send `md` with `write` (the save of the field it was typed in). */
  const send = useLeanCallback((md: string, write: typeof save) => {
    const field = keyRef.current!;
    const base = savedRef.current;
    const hash = hashRef.current;
    const seq = ++sendSeqRef.current;
    const words = { md, base, hash: hash ?? null };
    const answered = keepCopyIfSlow(copyOf(field), saveKey(field)!, words);
    const sent = sentRef.current;
    sent.add(md.trim());
    const gone = () => goneRef.current || keyRef.current !== field;
    keepSavingOver(saveKey(field)!, { text: md, base, hash }, 'a text field', write, { ours: (t) => sent.has(t.trim()), alone: gone })
      .then(({ answer: res, text: landed, over }) => {
        answered();
        if (unsavedText(saveKey(field)) === undefined) dropCopy(copyOf(field)); // else a newer text's
        // A text of this editor held meanwhile (an earlier visit's save gave up) is in the one that landed.
        const held = heldDraft(saveKey(field)!);
        if (held && sent.has(held.md.trim())) dropHeld(saveKey(field)!);
        // The answer can come long after (a restart): the editor may show another field by then.
        if (keyRef.current !== field) return;
        const next = (res as { contentHash?: string } | undefined)?.contentHash;
        const newest = sendSeqRef.current === seq;
        if (!newest && !next) return;
        if (next && ![hash, over, next].includes(hashRef.current)) return; // a newer version came in meanwhile
        // Merged while no editor showed it (closed, or another field open): what landed has `md` in it.
        if (landed !== md) { savedRef.current = md; reconcile(editorText() ?? md, { text: landed, hash: next ?? hashRef.current }); return; }
        moveTo(landed, next ?? hashRef.current);
        // Typed on meanwhile: still unsaved, and its own save is out or due.
        if (!newest || timerRef.current) return;
        dirtyRef.current = false;
        setSaveStatus('saved');
        // Adopt what we just wrote as the content STATE, even though the editor
        // already shows it. The shared editor skips ONE incoming `content` change
        // after a local edit (its "was I the source?" flag stays set until some
        // change consumes it), so leaving state on the pre-edit seed meant the
        // FIRST write from another surface was applied here and then swallowed by
        // the editor — stale text that the next autosave wrote back over it.
        setContent(md);
      })
      .catch((err) => {
        answered();
        if (err instanceof WriteSuperseded) return;
        if (gone()) {
          // No editor holds it any more: kept for when the field is opened again. A newer text of
          // it on its way looks after itself.
          if (unsavedText(saveKey(field)) !== undefined) return;
          holdOver(saveKey(field)!, { md, base, hash: hash ?? null, stillThere: true }, (t) => sent.has(t.trim()));
          dropCopy(copyOf(field)); // the hold has its own
          log.warn('frontend', 'the last save of a field was refused, its text is held', { key: field, error: String(err) });
          return;
        }
        keepCopy(copyOf(field), saveKey(field)!, words);
        const conflict = (err as { status?: number } | undefined)?.status === 409;
        if (conflict && hashRef.current !== hash) {
          // An earlier save of ours, or a merge, moved the base while this one was out.
          if (sendSeqRef.current === seq) saveSoon();
          return;
        }
        const theirs = movedText(err);
        if (theirs) {
          pastRef.current.delete(theirs.hash); // on disk now, so no late read
          if (!afterComposing(theirs, md)) reconcile(editorText() ?? md, theirs);
          return;
        }
        if (conflict) pastRef.current.delete((err as { body?: { currentHash?: string } }).body?.currentHash ?? '');
        setSaveStatus('error');
        // 409: the bytes on disk are not the bytes we edited. The text stays unsaved, and the
        // caller's re-read (onConflict) brings the other version in to be merged. Deliberately do
        // NOT adopt the server's currentHash here: that would arm the next keystroke as a silent
        // overwrite of bytes the user has never seen.
        if (conflict) onConflictRef.current?.();
      });
  }, []);

  /** `ours`, unsaved, meets the newest version: merged and sent, or held with its banner. */
  const reconcile = useLeanCallback((ours: string, newest = latestRef.current) => {
    const field = keyRef.current!;
    const { text: theirs, hash } = newest;
    const merge = threeWayMerge(sentRef.current.has(theirs.trim()) ? theirs : savedRef.current, ours, theirs);
    if (!merge.ok) {
      theirsRef.current = newest;
      stopSaving(saveKey(field)!); // a save still being tried again would write over what the banner asks about
      dirtyRef.current = false;
      setHeld(saveKey(field)!, { ...heldDraft(saveKey(field)!), md: ours, base: savedRef.current, hash: hashRef.current ?? null, stillThere: true });
      dropCopy(copyOf(field));
      show(ours);
      setSaveStatus('idle');
      if (!pendingRef.current) showPending({ kind: 'conflict', path: field });
      return;
    }
    if (merge.merged !== theirs) keepCopy(copyOf(field), saveKey(field)!, { md: merge.merged, base: theirs, hash: hash ?? null });
    dropHeld(saveKey(field)!);
    if (pendingRef.current) showPending(null);
    moveTo(theirs, hash);
    dirtyRef.current = merge.merged !== theirs;
    show(merge.merged);
    if (dirtyRef.current) { setSaveStatus('saving'); send(merge.merged, save); } else { dropCopy(copyOf(field)); setSaveStatus('saved'); }
  }, []);

  /**
   * A version that comes in while an input method composes a word here: it is taken in after the word.
   * One wait and one version, the last that came, whether the page heard of it or a save was refused
   * over it: two taken in one after the other put the older text back over the newer (2026-12-27).
   */
  const arrivedRef = useRef<Arrival | null>(null);
  const afterComposing = useLeanCallback((now: Version, md?: string): boolean => {
    const composing = untilComposed();
    if (!composing) return false;
    if (arrivedRef.current) { arrivedRef.current.now = now; arrivedRef.current.md = md ?? arrivedRef.current.md; return true; }
    const mine: Arrival = { now, md };
    arrivedRef.current = mine;
    void composing.then(() => {
      if (goneRef.current || arrivedRef.current !== mine) return;
      arrivedRef.current = null;
      takeIn(mine.now, mine.md);
    });
    return true;
  }, []);

  /**
   * The field shows `now`: another field, or a change from elsewhere, which meets text not saved yet
   * (`md`, that text when no editor can say it any more).
   */
  const takeIn = useLeanCallback((now: Version, md?: string) => {
    if (key === keyRef.current && (dirtyRef.current || pendingRef.current)) {
      const own = sentRef.current.has(now.text.trim());
      const news = now.hash ? now.hash !== hashRef.current && !pastRef.current.has(now.hash)
        : now.text.trim() !== savedRef.current.trim() && !own;
      // Its own save, heard of before its answer: what is typed since goes on from it.
      if (news && own && !pendingRef.current) { moveTo(now.text, now.hash); if (!timerRef.current) saveSoon(); return; }
      const ours = editorText() ?? heldDraft(saveKey(key)!)?.md ?? md;
      if (news && ours != null) reconcile(ours, now);
      return;
    }
    if (key !== keyRef.current) editorRef.current = null; // the other field's editor: nothing of this one goes into it
    keyRef.current = key;
    dirtyRef.current = false;
    if (pendingRef.current) showPending(null);
    const sending = unsavedText(saveKey(key));
    sentRef.current = new Set(sending === undefined ? [] : [sending.trim()]); // shown, so what is typed contains it
    earlierRef.current = sending !== undefined;
    const held = key && sending === undefined ? heldDraft(saveKey(key)!) : undefined;
    pastRef.current = new Set();
    savedRef.current = held?.base ?? now.text;
    hashRef.current = held ? held.hash ?? undefined : now.hash;
    setSaveStatus('idle');
    if (held) { reconcile(held.md, now); return; }
    show(key ? sending ?? now.text : null);
  }, []);

  useEffect(() => {
    const now = latestRef.current;
    if (key !== keyRef.current) arrivedRef.current = null;
    else if (untilComposed() && (editorRef.current || now.text !== savedRef.current)) {
      // A save of our own heard of, or a late read, is no news: the save's answer, or the next save, moves on from it.
      const old = now.text === savedRef.current || sentRef.current.has(now.text.trim()) || (!!now.hash && pastRef.current.has(now.hash));
      if (!old) afterComposing(now);
      return;
    }
    takeIn(now);
  }, [key, initial, opts.contentHash]);

  const saveSoon = useLeanCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const md = editorText();
      if (md === null) { setSaveStatus('idle'); return; }
      if (pendingRef.current) { // held: this edit may have made it merge
        if (untilComposed()) saveSoon(); else reconcile(md, theirsRef.current ?? undefined);
        return;
      }
      if (md === savedRef.current) { dirtyRef.current = false; dropCopy(copyOf(keyRef.current!)); setSaveStatus('saved'); return; }
      send(md, save);
    }, DEBOUNCE_MS);
  }, []);

  const onEditorUpdate = useCallback((editor: Editor) => {
    if (keyRef.current === null) return;
    editorRef.current = editor;
    if (earlierRef.current) { earlierRef.current = false; stopSaving(saveKey(keyRef.current)!); }
    dirtyRef.current = true;
    setSaveStatus('saving');
    saveSoon();
  }, []);

  // Flush a pending edit on unmount (field closed / page left), or as the field changes.
  useEffect(() => {
    goneRef.current = false;
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      const md = dirtyRef.current && keyRef.current !== null ? editorText() : null;
      if (md === null) return;
      if (pendingRef.current) setHeld(saveKey(keyRef.current)!, { ...heldDraft(saveKey(keyRef.current)!)!, md });
      else if (md !== savedRef.current) send(md, save);
      else dropCopy(copyOf(keyRef.current!)); // typed back to what is saved
    };
  }, [save]);
  useEffect(() => () => { goneRef.current = true; }, []);

  // The text a page that is gone left of this field (recover-unsaved.ts), met here as when the field opens on it.
  useEffect(() => (key === null ? undefined : onFieldText(saveKey(key)!, (left) => {
    if (dirtyRef.current || pendingRef.current || left.base === null || unsavedText(saveKey(key)) !== undefined) return false;
    const now = { text: savedRef.current, hash: hashRef.current };
    sentRef.current = new Set();
    savedRef.current = left.base;
    hashRef.current = left.hash ?? undefined;
    reconcile(left.md, now);
    return true;
  })), [key]);

  const loadingLatestRef = useRef(false);
  const applyExternalChange = useLeanCallback(async () => {
    const field = keyRef.current;
    if (!pendingRef.current || field === null || loadingLatestRef.current) return;
    loadingLatestRef.current = true;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    // The raw view's last keys go too, instead of coming back over the latest.
    const words = () => editorText() ?? heldDraft(saveKey(field)!)?.md;
    const ours = words();
    const here = () => !goneRef.current && keyRef.current === field && pendingRef.current !== null;
    let to: string | null = null;
    try {
      // In a note of its own first; when it cannot be, it stays here.
      if (ours != null && ours !== (theirsRef.current ?? latestRef.current).text) {
        to = await keepBeside(besideOf(saveKey(field)!), ours);
        if (!to) throw new Error('every name for it is taken.');
      }
      if (!here()) return;
      if (words() !== ours) { saveSoon(); return; } // typed since: that is in no note yet, so it stays
      const { text, hash } = theirsRef.current ?? latestRef.current;
      stopSaving(saveKey(field)!); // the words let go of here are not sent again
      dropHeld(saveKey(field)!);
      dropCopy(copyOf(field));
      showPending(null);
      dirtyRef.current = false;
      moveTo(text, hash);
      sentRef.current = new Set(); // the words let go of are in no text from here on
      show(text);
      setSaveStatus('idle');
      if (to) setKept({ kind: 'kept', path: field, message: to });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      log.warn('frontend', 'the latest was not loaded: the unsaved text of a field could not be kept in a note', { key: field, error: why });
      if (here()) showPending({ kind: 'conflict', path: field, message: why || 'The server did not answer.' });
    } finally { loadingLatestRef.current = false; }
  }, []);

  return { content, saveStatus, onEditorUpdate, pendingExternal: pendingExternal ?? kept, applyExternalChange };
}
