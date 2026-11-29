/**
 * One recording, opened: the Settings detail dialog (../SettingsDetailDialog.tsx: the overlay family's dialog in the
 * legible glass, portalled to <body>, its one close key always in view at the top, a full-height sheet on a phone).
 * Everything the recording has lives in it
 * (VoiceAccuracyTakeDetail): Play recording, Recalculate estimated errors, the engine switch, the
 * engine's text with its differences from the AI's guess marked, the legend, and what was probably
 * sent. Texts show in full; only the dialog's body scrolls, never sideways. The row it came from takes the focus
 * back when it closes (VoiceAccuracyTakes).
 */
import type { CompareEngineRow, CompareTake } from '@/api/stt-compare';
import { pointInTime } from '@/utils/time';
import { SettingsDetailDialog } from '../SettingsDetailDialog';
import { showEngineRow } from './VoiceAccuracyEngines';
import { VoiceAccuracyTakeDetail } from './VoiceAccuracyTakeDetail';

/** When a recording was made, how long it is, and where (the row's first line, the dialog's title). */
export function whenOf(take: CompareTake): string {
  const parts = [pointInTime(take.at)];
  if (take.durationSec) parts.push(`${Math.round(take.durationSec)} s`);
  if (take.source === 'phone') parts.push('Phone');
  return parts.join(' · ');
}

interface Props {
  take: CompareTake;
  /** The engine columns, in order. */
  engines: CompareEngineRow[];
  judge: CompareEngineRow | undefined;
  /** Changes when the recording changed in the list (a run moved it), so the detail reads it again. */
  version: string;
  /** Why the last Retry on this recording could not start. */
  retryError?: string;
  onRetry(engineId: string): void;
  onJudge(): Promise<string | null>;
  /** `returnFocus: false` when the focus goes somewhere else (the AI judge's row). */
  onClose(returnFocus?: boolean): void;
}

export function VoiceAccuracyTakeDialog({ take, engines, judge, version, retryError, onRetry, onJudge, onClose }: Props) {
  return (
    <SettingsDetailDialog
      title={`Recording of ${whenOf(take)}`}
      titleId={`va-take-dialog-title-${take.id}`}
      testId="va-take-dialog"
      data={{ 'data-take': take.id }}
      onClose={() => onClose()}
    >
      <VoiceAccuracyTakeDetail
        takeId={take.id}
        engines={engines}
        judge={judge}
        version={version}
        retryError={retryError}
        onRetry={onRetry}
        onJudge={onJudge}
        onShowJudge={() => { onClose(false); requestAnimationFrame(() => showEngineRow('judge')); }}
      />
    </SettingsDetailDialog>
  );
}
