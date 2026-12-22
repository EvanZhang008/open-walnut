import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { DRAWING_WIDTH, DRAWING_HEIGHT, DRAWING_TEXT_SIZE, drawingPoint, drawingTextLayout, hasDrawing, paintDrawing, paintDrawingItem, type DrawingItem, type DrawingPoint, type DrawingTool } from './drawing-model';
import './drawing-pad.css';
import { ICON_CLOSE } from '../common/Icons';
import { SegmentedControl, type SegmentedOption } from '@/components/controls';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import '@/styles/header-fit.css';
import { frameLater } from '@/utils/frame-later';
import { atTrapEnd, focusStopFrom } from '@/utils/focus-walk';

/** What a press asked of the open label, run once its dictated words are in. */
type LabelAction = { kind: 'close' } | { kind: 'tool'; tool: DrawingTool } | { kind: 'undo' } | { kind: 'clear' } | { kind: 'canvas'; at: DrawingPoint };

/** The three tools: one is always picked, so they are the shared segmented control (a radiogroup). */
const TOOL_OPTIONS: ReadonlyArray<SegmentedOption<DrawingTool>> = [
  { value: 'pen', label: <>Pen <kbd className="wn-keyboard-only">P</kbd></>, ariaLabel: 'Pen' },
  { value: 'eraser', label: <>Eraser <kbd className="wn-keyboard-only">E</kbd></>, ariaLabel: 'Eraser' },
  { value: 'text', label: <>Text <kbd className="wn-keyboard-only">T</kbd></>, ariaLabel: 'Text' },
];

const undoKeyLabel = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z';

export interface ClassicDrawingPadProps {
  open: boolean;
  draftId: string;
  onClose: () => void;
  onAttach: (file: File) => Promise<string | null>;
  canAttach: boolean;
}

/**
 * The composer's original drawing pad: pen, eraser and text on a fixed 1000x650 canvas, one sketch
 * per draft for the composer's life. DrawingPad.tsx shows it while the `drawing_app` experiment
 * is off.
 */
export function ClassicDrawingPad({ open, draftId, onClose, onAttach, canAttach }: ClassicDrawingPadProps) {
  const [drafts, setDrafts] = useState<Record<string, DrawingItem[]>>({});
  const items = drafts[draftId] ?? [];
  const change = (next: DrawingItem[]) => setDrafts(previous => ({ ...previous, [draftId]: next }));
  return <>
    {Object.values(drafts).some(hasDrawing) && <span hidden data-walnut-unsaved="A drawing that is not attached" />}
    {open && <DrawingDialog key={draftId} items={items} onChange={change} onClose={onClose} onAttach={onAttach} canAttach={canAttach} />}
  </>;
}

interface DialogProps extends Omit<ClassicDrawingPadProps, 'open' | 'draftId'> {
  items: DrawingItem[];
  onChange: (items: DrawingItem[]) => void;
}

function DrawingDialog({ items, onChange, onClose, onAttach, canAttach }: DialogProps) {
  const [tool, setTool] = useState<DrawingTool>('pen');
  // A phone layer: the family's 44 px rules reach the keys and segments of a dialog outside the app shell.
  const phone = usePhoneLayout();
  const [text, setText] = useState<{ at: DrawingPoint; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  // A label can be dictated: the composer's mic in the footer writes into the canvas text box.
  const textMic = useRef<BoxMicHandle | null>(null);
  const stroke = useRef<{ id: number; item: Extract<DrawingItem, { points: DrawingPoint[] }> } | null>(null);
  const previousFocus = useRef(document.activeElement);
  const currentItems = useRef(items);
  const mounted = useRef(true);
  currentItems.current = items;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const textLayout = text && canvas.current ? drawingTextLayout(canvas.current.getContext('2d')!, text.value, text.at) : null;
  const textFits = !textLayout || textLayout.height <= DRAWING_HEIGHT - 4;
  const commitText = () => {
    if (!textFits) return currentItems.current;
    const next = text?.value.trim() && textLayout ? [...currentItems.current, { kind: 'text' as const, at: textLayout.at, text: textLayout.lines.join('\n') }] : currentItems.current;
    currentItems.current = next;
    onChange(next);
    setText(null);
    return next;
  };
  const finishStroke = () => {
    const active = stroke.current;
    if (!active) return;
    stroke.current = null;
    const next = [...currentItems.current, active.item];
    currentItems.current = next;
    onChange(next);
    if (canvas.current?.hasPointerCapture(active.id)) canvas.current.releasePointerCapture(active.id);
  };
  const close = () => {
    if (busy || !textFits) return;
    finishStroke();
    commitText();
    onClose();
  };
  useModalOverlay(() => afterLabel({ kind: 'close' }));
  useLayoutEffect(() => {
    dialog.current?.focus();
    return () => {
      const before = previousFocus.current;
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paintDrawing(ctx, items);
  }, [items]);
  useLayoutEffect(() => { if (text) textArea.current?.focus(); }, [text?.at]);
  useLayoutEffect(() => {
    const paper = canvas.current!.parentElement!;
    const resize = () => paper.style.setProperty('--drawing-scale', String(canvas.current!.clientWidth / DRAWING_WIDTH));
    resize();
    // A later resize scales the paper's contents on the next frame (frame-later.ts).
    const later = frameLater(resize);
    const observer = new ResizeObserver(later);
    observer.observe(paper);
    return () => { observer.disconnect(); later.cancel(); };
  }, []);

  const chooseTool = (next: DrawingTool) => {
    if (!textFits) return;
    finishStroke();
    commitText();
    setTool(next);
    dialog.current?.focus();
  };
  const undo = () => {
    if (text && !textFits) { setText(null); dialog.current?.focus(); return; }
    finishStroke();
    const next = commitText().slice(0, -1);
    currentItems.current = next;
    onChange(next);
    dialog.current?.focus();
  };
  const clear = () => {
    if (!textFits) setText(null);
    finishStroke();
    const next = commitText();
    if (hasDrawing(next)) {
      currentItems.current = [...next, { kind: 'clear' }];
      onChange(currentItems.current);
    }
    dialog.current?.focus();
  };
  const pointAt = (e: PointerEvent<HTMLCanvasElement>) => drawingPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  const pointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (busy || !textFits || e.button !== 0 || stroke.current) return;
    e.preventDefault();
    const at = pointAt(e);
    // A label still being dictated gets its words first: the press keeps it (and opens the next
    // label at this point with the text tool) once they are in, and starts no stroke meanwhile.
    if (textMic.current?.busy()) { afterLabel({ kind: 'canvas', at }); return; }
    commitText();
    if (tool === 'text') { openLabel(at); return; }
    dialog.current?.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const item = { kind: tool, points: [at] };
    stroke.current = { id: e.pointerId, item };
    const ctx = e.currentTarget.getContext('2d');
    if (ctx) paintDrawingItem(ctx, item);
  };
  const pointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const active = stroke.current;
    if (!active || active.id !== e.pointerId) return;
    const point = pointAt(e);
    const previous = active.item.points.at(-1)!;
    active.item.points.push(point);
    const ctx = e.currentTarget.getContext('2d');
    if (ctx) paintDrawingItem(ctx, { kind: active.item.kind, points: [previous, point] });
  };
  const pointerEnd = (e: PointerEvent<HTMLCanvasElement>) => {
    if (stroke.current?.id === e.pointerId) finishStroke();
  };

  const attach = async () => {
    if (busy || !textFits || !canAttach || !canvas.current) return;
    finishStroke();
    const next = commitText();
    if (!hasDrawing(next)) return;
    const ctx = canvas.current.getContext('2d');
    if (!ctx) { setError('The drawing could not be exported. Try again.'); return; }
    paintDrawing(ctx, next);
    setBusy(true);
    setError(null);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.current!.toBlob(resolve, 'image/png'));
      if (!mounted.current) return;
      if (!blob) throw new Error('The drawing could not be exported. Try again.');
      const notice = await onAttach(new File([blob], `drawing-${Date.now()}.png`, { type: 'image/png' }));
      if (!mounted.current) return;
      if (notice) { setError(notice); return; }
      onChange([]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The drawing could not be attached. Try again.');
    } finally {
      if (mounted.current) { setBusy(false); dialog.current?.focus(); }
    }
  };

  // Leave room to type at the right and bottom edges.
  const openLabel = (at: DrawingPoint) => setText({ at: { x: Math.min(at.x, DRAWING_WIDTH - 180), y: Math.min(at.y, DRAWING_HEIGHT - 60) }, value: '' });

  // Every action that keeps the label (a canvas press, a tool, Undo, Clear, Close) waits for a label
  // still being dictated, then runs on the render that holds its words: committing it now would keep
  // the live preview and drop the final words with the mic. A second action while it waits replaces
  // the first; Esc still cancels the label.
  const pendingAction = useRef<LabelAction | null>(null);
  const runAction = (action: LabelAction) => {
    if (action.kind === 'close') close();
    else if (action.kind === 'tool') chooseTool(action.tool);
    else if (action.kind === 'undo') undo();
    else if (action.kind === 'clear') clear();
    else if (!busy && textFits) {
      commitText();
      if (tool === 'text') openLabel(action.at);
      else dialog.current?.focus();
    }
  };
  const actionGate = useSendAfterDictation([textMic], () => {
    const action = pendingAction.current;
    pendingAction.current = null;
    if (action) runAction(action);
  });
  const afterLabel = (action: LabelAction) => {
    if (!textMic.current?.busy()) { runAction(action); return; }
    pendingAction.current = action;
    if (!actionGate.waiting) actionGate.send();
  };

  // Keep text (Cmd/Ctrl+Enter) and Attach wait for a label still being dictated.
  const keepTextNow = () => { if (textFits) { commitText(); dialog.current?.focus(); } };
  const keepGate = useSendAfterDictation([textMic], keepTextNow);
  const attachGate = useSendAfterDictation([textMic], () => void attach());

  // Keys stay in the dialog (the composer's shortcuts must not act under it); Esc goes on to the
  // dialog's close (useModalOverlay), unless a label is being typed: then it drops the label.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    keepKeysInside(e);
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Tab') {
      const controls = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled), textarea, [role="radio"][tabindex="0"]')];
      const active = document.activeElement;
      if (active === dialog.current || atTrapEnd(controls, active, e.shiftKey)) { e.preventDefault(); focusStopFrom(controls, e.shiftKey ? -1 : 0, e.shiftKey); }
      return;
    }
    if (e.key === 'Escape') {
      if (text) { e.preventDefault(); e.stopPropagation(); setText(null); dialog.current?.focus(); }
      return;
    }
    if (busy) return;
    if (e.target instanceof HTMLTextAreaElement) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); keepGate.send(); }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); afterLabel({ kind: 'undo' }); }
    else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      const key = e.key.toLowerCase();
      if (!e.shiftKey && (key === 'p' || key === 'e' || key === 't')) { e.preventDefault(); afterLabel({ kind: 'tool', tool: key === 'p' ? 'pen' : key === 'e' ? 'eraser' : 'text' }); }
      else if (e.shiftKey && e.key === 'Backspace') { e.preventDefault(); afterLabel({ kind: 'clear' }); }
    }
  };
  const nonempty = hasDrawing(items) || !!text?.value.trim();
  return createPortal(
    <div className={`drawing-pad-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onPointerDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) { e.preventDefault(); dialog.current?.focus(); } }} onKeyDownCapture={onKeyDown}>
      <div ref={dialog} className="drawing-pad wn-dialog" role="dialog" aria-modal="true" aria-label="Drawing" tabIndex={-1}>
        <header className="drawing-pad-header wn-dialog-head" data-fit-header="">
          <h2 className="app-modal-title" data-fit-title="">Drawing</h2>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={() => afterLabel({ kind: 'close' })} disabled={busy} aria-label="Close drawing">{ICON_CLOSE}</button>
        </header>
        <div className="drawing-pad-tools" role="toolbar" aria-label="Drawing tools">
          {/* reselect: a press on the picked tool keeps the label being typed, as a press on any tool does. */}
          <SegmentedControl aria-label="Tool" value={tool} options={TOOL_OPTIONS} disabled={busy} reselect onChange={(name) => afterLabel({ kind: 'tool', tool: name })} />
          <span className="drawing-pad-tools-gap" />
          <button type="button" className="btn btn-sm" disabled={busy || (!items.length && !text?.value.trim())} onClick={() => afterLabel({ kind: 'undo' })} aria-label="Undo" title="Undo (⌘Z / Ctrl+Z)">Undo <kbd className="wn-keyboard-only">{undoKeyLabel}</kbd></button>
          <button type="button" className="btn btn-sm" disabled={busy || !nonempty} onClick={() => afterLabel({ kind: 'clear' })} aria-label="Clear" title="Clear (Shift+Backspace)">Clear <kbd className="wn-keyboard-only">⇧⌫</kbd></button>
        </div>
        <div className="drawing-pad-paper" data-tool={tool}>
          <canvas ref={canvas} width={DRAWING_WIDTH} height={DRAWING_HEIGHT} aria-label="Drawing canvas" onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd} />
          {text && textLayout && <textarea ref={textArea} className="drawing-pad-text" aria-label="Canvas text" data-no-draft="document" disabled={busy} value={text.value} onChange={(e) => setText({ ...text, value: e.target.value })} style={{ left: `${textLayout.at.x / DRAWING_WIDTH * 100}%`, top: `${textLayout.at.y / DRAWING_HEIGHT * 100}%`, width: `${textLayout.width / DRAWING_WIDTH * 100}%`, height: `calc(var(--drawing-scale) * ${Math.min(DRAWING_HEIGHT - 4, textLayout.height)}px)`, fontSize: `calc(var(--drawing-scale) * ${DRAWING_TEXT_SIZE}px)` }} rows={1} wrap="soft" spellCheck={false} />}
        </div>
        <footer className="drawing-pad-footer">
          <span role={error || !textFits ? 'alert' : undefined}>{!textFits ? <>This label is taller than the canvas. Shorten it<span className="wn-keyboard-only"> or press Esc to cancel</span>.</> : error ?? (text ? <>Click the canvas<span className="wn-keyboard-only"> or press ⌘Enter / Ctrl+Enter</span> to keep text.<span className="wn-keyboard-only"> Esc cancels text.</span></> : 'Close keeps your sketch in this composer.')}</span>
          {text && <BoxMic boxRef={textArea} text={text.value} setText={(value) => setText((t) => (t ? { ...t, value } : t))} handleRef={textMic} target={text.at} disabled={busy} />}
          <button type="button" className="btn btn-primary drawing-pad-attach" aria-busy={busy || undefined} onClick={attachGate.send} disabled={busy || ((!textFits || !nonempty || !canAttach) && !attachGate.waiting)} title={!canAttach ? 'Attachment limit reached' : 'Add this picture to your message'} {...dictationWaitProps(attachGate)}>{busy ? 'Attaching…' : 'Attach drawing'}</button>
        </footer>
      </div>
    </div>, document.body,
  );
}
