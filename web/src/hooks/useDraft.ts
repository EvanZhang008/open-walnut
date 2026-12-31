/**
 * A box's unsent words, kept in the draft store (utils/drafts.ts) under `key`.
 *
 *   const draft = useDraft(draftKey('question', sessionId, threadKey));
 *   <textarea data-draft-key={draft.key} value={draft.text} onChange={(e) => draft.setText(e.target.value)} />
 *   // after the send succeeded:
 *   draft.clear();
 *
 * Every change is written within DEBOUNCE_MS, and at once when the box unmounts,
 * moves to another key, or the page is about to reload or close. The element
 * carries `data-draft-key` so a reload's unsaved-work check knows its text is
 * kept, and so the ratchet can see the box is wired. A change made somewhere
 * else (another window or device) shows here when this box is not being typed in.
 *
 * `baseline` is the text that means "nothing unsaved" (an edit field's saved
 * value): the box starts from it when there is no draft, and text equal to it
 * is no draft.
 */
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { discardedSince, draftRevision, draftSaveMark, isSentDraftCopy, markDraftSent, onDraftSendNews, onPageGoing, readDraft, refusedInFront, settleSentDraft, shownDraft, subscribeDraft, writeDraft } from '@/utils/drafts';
import { DRAFT_FLUSH_EVENT, noteDraftWrite, type DraftFlushDetail } from '@/utils/unsaved-work';

const DEBOUNCE_MS = 300;

export interface DraftHandle {
  /** The key (null: this box keeps nothing yet, e.g. its object has no id). */
  key: string | null;
  text: string;
  setText: (next: SetStateAction<string>) => void;
  /**
   * Sent, or the person cleared it: the draft is gone and the box empties (to
   * `baseline`). Pass the key the sent words were read under (`draft.key` taken
   * before an await): only that draft goes, and the box empties only if it still
   * shows it, so a send that finishes after the box moved to another object
   * never wipes that object's words. With `sentText`, words typed in the box
   * while the send was on its way (the box no longer shows what was sent) stay.
   */
  clear: (sentKey?: string | null, sentText?: string) => void;
  /** Write the change still waiting on the debounce now. */
  flush: () => void;
}

function draftElements(key: string): Element[] {
  try { return Array.from(document.querySelectorAll(`[data-draft-key="${CSS.escape(key)}"]`)); } catch { return []; }
}

/**
 * `followElsewhere: false` takes a draft typed in another window or device only when the box
 * mounts (or moves to another key), never while it is on screen: for a box the hook cannot see
 * the focus of (a plugin's editor carries no `data-draft-key`), so a change elsewhere never
 * replaces the words being typed (for example, when the same plugin is open in two tabs).
 */
export function useDraft(key: string | null | undefined, opts: { baseline?: string; followElsewhere?: boolean } = {}): DraftHandle {
  const followElsewhere = opts.followElsewhere ?? true;
  const k = key || null;
  const baseline = opts.baseline ?? '';
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  // The words a box shows (drafts.ts shownDraft): never those of a send on its way or accepted.
  const load = (from: string | null) => (from && shownDraft(from)) || baselineRef.current;

  const [stateText, setTextState] = useState(() => load(k));
  // Set by a clear, until the box is typed in or loads other words: the box shows its baseline as
  // it is in this render. A save whose reply moves the baseline clears in the same render, and the
  // old baseline (read when clear ran) must not show for a frame as unsaved words against the new one.
  const followBase = useRef(false);
  const text = followBase.current ? baseline : stateText;
  const textRef = useRef(text);
  textRef.current = text;
  const keyRef = useRef(k);
  const pending = useRef<{ key: string; text: string; mark: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The mark of the words last typed here (0: none), for the reload flush.
  const typedMark = useRef(0);
  // This box, as the sender its own send news names (it settles itself).
  const me = useRef<object>({});
  // The mark of the moment the box began to show its words (typed here, loaded, or followed from
  // another box): a send of them began no later. A clear after the send was accepted settles from
  // here, so words typed in another box of the key during the send (the same words included) are
  // newer than the send and stay (drafts.ts markDraftSent `at`, settleSentDraft).
  const shownSince = useRef(0);
  if (shownSince.current === 0) shownSince.current = draftSaveMark();

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const p = pending.current;
    pending.current = null;
    // The owner discarded the draft after these words were typed, or they were
    // sent since (utils/drafts.ts).
    if (!p || discardedSince(p.key, p.mark) || isSentDraftCopy(p.key, p.text, p.mark)) return;
    // Typed here: their revision was taken as they were typed (own).
    writeDraft(p.key, p.text === baselineRef.current ? '' : p.text, { own: true });
    noteDraftWrite();
  }, []);

  // Another key (the box now belongs to another object): the old one's words are
  // written there first, then this key's are read.
  useEffect(() => {
    if (keyRef.current === k) return;
    flush();
    keyRef.current = k;
    const next = load(k);
    shownSince.current = draftSaveMark();
    followBase.current = false;
    textRef.current = next;
    setTextState(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, flush]);

  // A baseline that changes under an untouched box (the saved value moved) is shown.
  useEffect(() => {
    const kk = keyRef.current;
    if (pending.current || (kk && shownDraft(kk))) return;
    if (textRef.current !== baseline) shownSince.current = draftSaveMark();
    textRef.current = baseline;
    setTextState(baseline);
  }, [baseline]);

  // Unmounted, or the page going right after a key: written now, not with the timer.
  useEffect(() => { const off = onPageGoing(flush); return () => { off(); flush(); }; }, [flush]);

  const setText = useCallback((next: SetStateAction<string>) => {
    const value = typeof next === 'function' ? (next as (prev: string) => string)(textRef.current) : next;
    followBase.current = false;
    textRef.current = value;
    setTextState(value);
    const kk = keyRef.current;
    if (!kk) return;
    typedMark.current = draftSaveMark(kk);
    shownSince.current = typedMark.current;
    pending.current = { key: kk, text: value, mark: typedMark.current };
    clearTimeout(timer.current);
    // An emptied box (or one back at its saved value) is written at once: no draft is left
    // for a window that closes right after.
    timer.current = setTimeout(flush, value === baselineRef.current || value === '' ? 0 : DEBOUNCE_MS);
  }, [flush]);

  const clear = useCallback((sentKey?: string | null, sentText?: string) => {
    const kk = keyRef.current;
    const target = sentKey === undefined ? kk : sentKey;
    // Every box of the key, and the server's copy, now leaves the sent words out.
    const sent = sentText ?? (target === kk ? textRef.current : '');
    // When the send began: the moment this box began to show the words (it has shown them since),
    // or now for a box that moved on to another key meanwhile.
    const since = target === kk && textRef.current.trim() === sent.trim() ? shownSince.current : draftSaveMark();
    if (target) markDraftSent(target, sent, since);
    if (sentText !== undefined && target === kk && textRef.current.trim() !== sentText.trim()) {
      // This box shows other words now (typed since): they stay, here and stored. Every other box
      // of the key still showing the sent words empties all the same (settleSentDraft removes only
      // a stored copy of exactly them that nobody wrote again since the send).
      if (target && sent.trim()) settleSentDraft(target, sent, since, me.current);
      return;
    }
    if (target) {
      // Another box typed in the key after the send began (the same words included): its words stay.
      if (draftRevision(target) <= since) { writeDraft(target, ''); noteDraftWrite(); }
      // Every other box of the key still showing the sent words empties too (focused or not).
      if (sent.trim()) settleSentDraft(target, sent, since, me.current);
    }
    if (target !== kk && sentKey !== undefined) return;
    clearTimeout(timer.current);
    pending.current = null;
    followBase.current = true;
    textRef.current = baselineRef.current;
    setTextState(baselineRef.current);
  }, []);

  // A send from any box of this key (drafts.ts onDraftSendNews): begun or accepted (or a Retry of
  // restored words), a box still showing them empties, focused or not; refused, an empty box shows
  // them again. Words typed here since the send stay; a refused send with no row of its own
  // (`held`) goes in front of them, shown and stored at once.
  useEffect(() => onDraftSendNews((n) => {
    const kk = keyRef.current;
    // `gone` and `holds` are a session's message box's alone (ChatInput).
    if (n.kind === 'gone' || n.kind === 'holds' || n.from === me.current || n.key !== kk) return;
    const own = !!pending.current || typedMark.current > n.since;
    // A Retry of restored words (drafts.ts settleRetriedDraft) settles them whatever this box owes.
    if (n.since !== Number.POSITIVE_INFINITY && own && !(n.kind === 'back' && n.held !== undefined)) return;
    const shown = textRef.current === baselineRef.current ? '' : textRef.current;
    if (n.kind !== 'back' ? shown.trim() !== n.text.trim() : n.held === undefined && shown.trim() !== '') return shown.trim() === n.text.trim() || undefined;
    const next = n.kind !== 'back' ? baselineRef.current : refusedInFront(n.text, n.held !== undefined && !(own && shown.trim()) ? n.held : shown);
    clearTimeout(timer.current);
    pending.current = null;
    shownSince.current = draftSaveMark();
    followBase.current = n.kind !== 'back';
    textRef.current = next;
    setTextState(next);
    if (n.kind !== 'back') return undefined;
    // Kept at once, whatever the box held: the stored draft and the box agree after a refusal.
    if (readDraft(kk) !== next) {
      typedMark.current = draftSaveMark(kk);
      shownSince.current = typedMark.current;
      writeDraft(kk, next === baselineRef.current ? '' : next, { own: true });
      noteDraftWrite();
    }
    return true;
  }), []);

  // A reload or an app restart asks every box to save now; this one claims its elements.
  useEffect(() => {
    const onFlush = (e: Event) => {
      const kk = keyRef.current;
      const detail = (e as CustomEvent<DraftFlushDetail>).detail;
      if (!kk || !detail?.claims) return;
      if (pending.current) flush();
      const stored = readDraft(kk);
      const t = textRef.current;
      if (t !== baselineRef.current && stored !== t && !isSentDraftCopy(kk, t, typedMark.current)) { writeDraft(kk, t, { own: true }); noteDraftWrite(); }
      for (const element of draftElements(kk)) detail.claims.push({ element, key: kk, text: readDraft(kk) });
    };
    window.addEventListener(DRAFT_FLUSH_EVENT, onFlush);
    return () => window.removeEventListener(DRAFT_FLUSH_EVENT, onFlush);
  }, [flush]);

  // Typed in another window or on another device: shown while this box is not in use.
  useEffect(() => {
    if (!k) return;
    // Another box of this key that unmounted in the same commit (a card closing
    // as its compact twin comes back) wrote its words after this one's first
    // render read the store, and before this subscription: read it once more.
    const stored = load(k);  // eslint-disable-line react-hooks/exhaustive-deps -- reads the store now
    if (!pending.current && stored !== textRef.current) {
      const active = document.activeElement;
      if (!(active && active.getAttribute('data-draft-key') === k)) {
        followBase.current = false;
        shownSince.current = draftSaveMark();
        textRef.current = stored;
        setTextState(stored);
      }
    }
    if (!followElsewhere) return undefined;
    return subscribeDraft(k, (remote) => {
      if (pending.current) return;
      const active = document.activeElement;
      if (active && active.getAttribute('data-draft-key') === k) return;
      const next = remote || baselineRef.current;
      // Shown from now (the same words again from another box are no new showing).
      if (next !== textRef.current) shownSince.current = draftSaveMark();
      followBase.current = !remote;
      textRef.current = next;
      setTextState(next);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixed per call site
  }, [k]);

  return { key: k, text, setText, clear, flush };
}

export interface DraftValueHandle<T> {
  key: string | null;
  value: T;
  setValue: (next: SetStateAction<T>) => void;
  /** Saved or cancelled: back to `baseline`, draft gone (same `sentKey` rule as useDraft). */
  clear: (sentKey?: string | null, sentText?: string) => void;
  /** The value differs from `baseline` (there is something unsaved). */
  dirty: boolean;
}

/**
 * A form's several fields as ONE draft (JSON under `key`), for a form that holds
 * its fields in one state object. `baseline` is the saved value (or the empty
 * form): the form starts from the draft when there is one, else from it, and a
 * value equal to it is no draft. Every field's element carries
 * `data-draft-key={form.key}`.
 */
export function useDraftValue<T>(key: string | null | undefined, baseline: T): DraftValueHandle<T> {
  const base = JSON.stringify(baseline) ?? '';
  const draft = useDraft(key, { baseline: base });
  const baseRef = useRef(baseline);
  baseRef.current = baseline;
  const parse = (text: string): T => {
    if (text === base) return baseRef.current;
    try { return JSON.parse(text) as T; } catch { return baseRef.current; }
  };
  const value = parse(draft.text);
  const { setText } = draft;
  const setValue = useCallback((next: SetStateAction<T>) => {
    setText((prevText) => {
      let prev: T;
      try { prev = JSON.parse(prevText) as T; } catch { prev = baseRef.current; }
      const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      return JSON.stringify(v) ?? '';
    });
  }, [setText]);
  return { key: draft.key, value, setValue, clear: draft.clear, dirty: draft.text !== base };
}

/**
 * For a box that writes its draft itself (writeDraft / writeDraftJson, at once):
 * a reload's unsaved-work check learns its elements are kept.
 */
export function useDraftClaim(key: string | null | undefined): void {
  useEffect(() => {
    if (!key) return;
    const onFlush = (e: Event) => {
      const detail = (e as CustomEvent<DraftFlushDetail>).detail;
      const stored = readDraft(key);
      if (!detail?.claims || !stored) return;
      for (const element of draftElements(key)) detail.claims.push({ element, key, text: stored });
    };
    window.addEventListener(DRAFT_FLUSH_EVENT, onFlush);
    return () => window.removeEventListener(DRAFT_FLUSH_EVENT, onFlush);
  }, [key]);
}
