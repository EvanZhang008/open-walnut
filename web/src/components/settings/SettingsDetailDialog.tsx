/**
 * The Settings detail dialog: one thing opened from a Settings row (a Voice Accuracy recording, the agents' move after
 * a leader switch), so the row never grows in place. A dialog of the overlay family (`wn-dialog` over a `wn-scrim`,
 * standard.md "Overlays"; useModalOverlay: Escape and a click outside close it, the page behind stops scrolling) in
 * the legible glass (`wn-glass`), portalled to <body>, on the dialog layer (`--z-modal`, from the scrim) above the
 * phone's top bar, with its one close key always in view at the top (2026-11-22: its scrim had no layer, so on a
 * phone the top bar sat over the Close and took its clicks). Only its body scrolls, never sideways. On a phone it is
 * a full-height sheet, and its scrim is a phone layer (`is-phone-layer`), so its keys and folds take the 44 px phone
 * targets their own rules give them (buttons.css, choice-controls.css). Its look: styles/settings-detail-dialog.css.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ModalOverlayOwner, useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { ICON_CLOSE } from '@/components/common/Icons';
import '@/styles/settings-detail-dialog.css';

interface Props {
  title: ReactNode;
  /** The title's element id (the dialog's accessible name). */
  titleId: string;
  /** The dialog's test id; its close key is `<id>-close`. */
  testId: string;
  /** More `data-*` attributes for the dialog (what it shows). */
  data?: Record<`data-${string}`, string | undefined>;
  onClose(): void;
  children: ReactNode;
}

export function SettingsDetailDialog({ title, titleId, testId, data, onClose, children }: Props) {
  const owner = useModalOverlay(() => onClose());
  const box = useRef<HTMLDivElement>(null);
  const sheet = usePhoneLayout();
  // The focus moves into the dialog when it opens, so Tab and a screen reader start there.
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  return createPortal(
    <ModalOverlayOwner.Provider value={owner}>
      <div className={`app-modal-overlay settings-detail-overlay wn-scrim${sheet ? ' is-phone-layer' : ''}`} data-sheet={sheet ? 'true' : undefined} onMouseDown={() => onClose()}>
        <div
          className="app-modal settings-detail-dialog wn-dialog wn-glass"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-testid={testId}
          {...data}
          data-sheet={sheet ? 'true' : undefined}
          ref={box}
          tabIndex={-1}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <header className="settings-detail-dialog-head wn-dialog-head" data-fit-header data-fit-top>
            <h2 className="app-modal-title settings-detail-dialog-title" id={titleId} data-fit-title>{title}</h2>
            <button type="button" className="btn btn-icon wn-dialog-close" aria-label="Close" title="Close" data-testid={`${testId}-close`} onClick={() => onClose()}>{ICON_CLOSE}</button>
          </header>
          <div className="settings-detail-dialog-body">{children}</div>
        </div>
      </div>
    </ModalOverlayOwner.Provider>,
    document.body,
  );
}
