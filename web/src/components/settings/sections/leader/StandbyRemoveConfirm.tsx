/**
 * "Remove cloud-box?" for the host that holds the standby copy (HostRow.tsx asks it instead of RemoveConfirmRow): Remove
 * unlocks only once the copy is stopped, which its "Stop the copy" does here as Stop... in its Details does
 * (useStandbyStop.ts: the takeover off, a read back of the standby's watch that shows no takeover will start, run or
 * wait, then the copies stop). One that does not go through keeps Remove locked and says why in the row's error line.
 * Once the copy stopped, Remove goes as any host's, with the host's own note (what removing it leaves behind) and what
 * protection is left when it keeps a witness. The server refuses the removal too while it holds the copy (409
 * standby_host).
 */
import { useEffect, useId, type KeyboardEvent, type ReactNode } from 'react';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { focusLanded } from '@/utils/focus-landed';
import { useLeaderHosts } from './LeaderHostsContext';
import { holdsStandby, witnessWords } from './row-locks';
import { listWords } from './leader-hosts-model';
import { refusalLine } from './standby-part-model';
import { useStandbyStop } from './useStandbyStop';

export function StandbyRemoveConfirm({ host, name, note: hostNote, busy, onCancel, onConfirm }: {
  host: string;
  name: string;
  /** The host's own removal note (RemoveConfirmRow's: what removing it leaves behind). */
  note?: ReactNode;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ctx = useLeaderHosts();
  const s = useStandbyStop(name, host);
  const cancelId = `rm-standby-${useId().replace(/:/g, '')}`;
  const questionId = `${cancelId}-q`;
  useEffect(() => {
    const raf = requestAnimationFrame(() => focusLanded(document.getElementById(cancelId)));
    return () => cancelAnimationFrame(raf);
  }, [cancelId]);
  const f = ctx?.facts;
  const holds = holdsStandby(f, host);
  const kept = (f?.witnessPlaces ?? []).filter((w) => w.host === host).map((w) => w.id);
  const of = f?.witnessPlaces?.length ?? 0;
  const keeps = kept.length ? `your standby copy and ${listWords(kept.map(witnessWords))}` : 'your standby copy';
  // Stopped by this confirm or by Stop... (the server's last stop names this host): the copy here stopped. Else the
  // copy is kept elsewhere by now (another window moved it): this host goes as any host, and nothing says it stopped.
  const stoppedHere = s.stopped || (!!f?.standbyStop?.stopped && f.standbyStop.host === host);
  const note = holds
    ? `It holds ${keeps}. Remove unlocks once the copy is stopped: Stop the copy turns the automatic takeover off, checks that none will start, then stops copying.`
    : stoppedHere
      ? 'The standby copy stopped: no takeover will start from it. The copy stays there until you delete it.'
      : 'It no longer holds your standby copy: it is kept elsewhere now.';
  return (
    <SettingsRow
      indent
      className="rh-row-confirm"
      data-testid="rh-standby-remove"
      label={<span id={questionId}>{`Remove ${name}?`}</span>}
      help={
        <span className="rh-leader-lines">
          <span>{note}</span>
          {hostNote && <span data-testid="rh-standby-remove-host-note">{hostNote}</span>}
          {kept.length > 0 && of > 0 && <span data-testid="rh-standby-remove-witness">{`Then ${of - kept.length} of ${of} witnesses are left: losing one more can cost Walnut its permission to write.`}</span>}
        </span>
      }
      error={s.refused && holds ? <span data-testid="rh-standby-remove-refused">{refusalLine(s.refused, name)}</span> : null}
      onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }}
      control={
        <>
          <SettingsButton id={cancelId} variant="ghost" onClick={onCancel} aria-describedby={questionId} data-testid="rh-standby-remove-cancel">Cancel</SettingsButton>
          {holds && (
            <SettingsButton
              holdFocus
              busy={s.busy}
              busyLabel="Stopping..."
              // Stopped: its key goes, and the focus lands on Cancel, never on the red Remove it unlocked.
              onClick={() => { void s.stop().then((ok) => { if (ok) requestAnimationFrame(() => focusLanded(document.getElementById(cancelId))); }); }}
              aria-describedby={questionId}
              data-testid="rh-standby-remove-stop"
            >
              Stop the copy
            </SettingsButton>
          )}
          <SettingsButton variant="danger-confirm" holdFocus busy={busy} busyLabel="Removing..." disabled={holds} onClick={onConfirm} aria-describedby={questionId} data-testid="rh-standby-remove-remove">
            Remove
          </SettingsButton>
        </>
      }
    />
  );
}
