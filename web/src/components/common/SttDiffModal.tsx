/**
 * A/B comparison popup for one voice recording: merged word-level diff of the
 * two engines' transcriptions, per-engine latency, and Insert for either text.
 * Opened from the mic dropdown's "Diff" button — the dropdown is too small to
 * read two full transcripts, this is the roomy view.
 */
import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { diffSpeech, diffStats } from '@/utils/stt-diff';
import type { VoiceRecording } from '@/api/stt';
import { ICON_CLOSE } from './Icons';
import { pointInTime } from '@/utils/time';

interface SttDiffModalProps {
  rec: VoiceRecording;
  onInsert: (text: string) => void;
  onClose: () => void;
}

const fmtLatency = (ms?: number) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)}s` : '—');

export function SttDiffModal({ rec, onInsert, onClose }: SttDiffModalProps) {
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  useModalOverlay(onClose);

  const primaryText = rec.result?.text ?? '';
  const secondaryText = rec.secondary?.text ?? '';
  const segs = useMemo(() => diffSpeech(primaryText, secondaryText), [primaryText, secondaryText]);
  const stats = useMemo(() => diffStats(segs), [segs]);
  const identical = stats.aOnly === 0 && stats.bOnly === 0;
  const time = pointInTime(rec.timestamp);

  return createPortal(
    <div className={`app-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="app-modal stt-diff-modal wn-dialog" role="dialog" aria-modal="true" aria-label="Compare transcriptions">
        <div className="app-modal-title stt-diff-title wn-dialog-head">
          <span>Voice A/B · {time}</span>
          <button type="button" className="btn btn-icon wn-dialog-close" aria-label="Close" onClick={onClose}>{ICON_CLOSE}</button>
        </div>

        {/* Merged diff — the actual comparison. Trivial (punctuation-only)
            changes are dimmed so real word differences stand out. */}
        <div className="stt-diff-legend">
          <span className="badge stt-diff-chip stt-diff-chip-a"><span>{rec.engine ?? 'primary'} · {fmtLatency(rec.result?.durationMs)}</span></span>
          <span className="badge stt-diff-chip stt-diff-chip-b"><span>{rec.secondary?.engine ?? 'secondary'} · {fmtLatency(rec.secondary?.durationMs)}</span></span>
          <span className="stt-diff-note">
            {identical ? 'identical (ignoring punctuation)' : `differs: ${stats.aOnly + stats.bOnly} chars`}
          </span>
        </div>
        <div className="stt-diff-merged">
          {segs.map((s, i) => (
            <span
              key={i}
              className={
                s.kind === 'same' ? undefined
                : s.trivial ? 'stt-diff-trivial'
                : s.kind === 'a' ? 'stt-diff-a' : 'stt-diff-b'
              }
            >
              {s.text}
            </span>
          ))}
        </div>

        {/* Full texts, each insertable */}
        <div className="stt-diff-panels">
          <div className="stt-diff-panel">
            <div className="stt-diff-panel-head">
              <span className="badge stt-diff-chip stt-diff-chip-a"><span>{rec.engine ?? 'primary'}</span></span>
              {primaryText && (
                <button type="button" className="btn btn-sm" onClick={() => onInsert(primaryText)}>Insert</button>
              )}
            </div>
            <div className="stt-diff-panel-text">{primaryText || (rec.error ? `Failed: ${rec.error}` : 'No transcription')}</div>{/* empty-state-ok: one engine's text of a recording */}
          </div>
          <div className="stt-diff-panel">
            <div className="stt-diff-panel-head">
              <span className="badge stt-diff-chip stt-diff-chip-b"><span>{rec.secondary?.engine ?? 'secondary'}</span></span>
              {secondaryText && (
                <button type="button" className="btn btn-sm" onClick={() => onInsert(secondaryText)}>Insert</button>
              )}
            </div>
            <div className="stt-diff-panel-text">
              {secondaryText || (rec.secondary?.error ? `Failed: ${rec.secondary.error}` : 'Secondary engine still running…')}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
