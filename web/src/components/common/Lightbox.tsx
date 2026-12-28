import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { ICON_CROSS } from '@/components/common/Icons';

interface LightboxProps {
  src: string;
  alt?: string;
  onClose: () => void;
}

/** A picture shown large. A click anywhere on it, or Escape, closes it and nothing under it. */
export function Lightbox({ src, alt, onClose }: LightboxProps) {
  useModalOverlay(onClose);
  const overlay = useRef<HTMLDivElement>(null);
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  const close = useCommittedRef(onClose);
  // The keyboard is in the picture while it is open: Tab stays on its close key, and the close
  // gives the keyboard back (2026-12-25: Tab walked the chat under the picture).
  useEffect(() => { setOverlayEl(overlay.current); }, []);
  useDialogFocus(overlayEl, 'Image preview');

  // It is always the top layer, so it takes its presses and Escape first (window, capture). A card
  // under it (a thread's, a Board's) closes on a press outside itself or on Escape, and it would go
  // with the words being written in it.
  useEffect(() => {
    const onPress = (e: Event) => { if (overlay.current?.contains(e.target as Node)) e.stopPropagation(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault(); // before the stop: useModalOverlay says why
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('mousedown', onPress, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('mousedown', onPress, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [close]);

  return createPortal(
    // React bubbles a portal's click to the component that opened it: stopped here.
    <div ref={overlay} className="lightbox-overlay wn-cover" data-modal-focus="" role="dialog" aria-modal="true" aria-label="Image preview" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <button className="lightbox-close wn-cover-part" aria-label="Close image preview">{ICON_CROSS}</button>
      <img className="lightbox-image wn-cover-part" src={src} alt={alt || 'Image preview'} />
    </div>,
    document.body,
  );
}
