/**
 * "Remove cloud-box?" for the host that holds the standby copy (HostRow.tsx asks it instead of RemoveConfirmRow): Remove
 * unlocks only after a read back of the standby's watch shows no takeover will start, run or wait, which the stop of
 * the copy makes first (useStandbyStop.ts: the takeover off, the read back, then the copies stop). A read back that
 * cannot show it keeps Remove locked and says why, with "Read back again". Once the copy stopped, Remove goes as any
 * host's, and the row says what protection is left when the host keeps a witness. The server refuses the removal too
 * while the host holds the copy (409 standby_host).
 */
import { useEffect, useId, type KeyboardEvent } from 'react';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { focusLanded } from '@/utils/focus-landed';
import { useLeaderHosts } from './LeaderHostsContext';
import { holdsStandby, listWords, witnessWords } from './row-locks';
import { useStandbyStop } from './useStandbyStop';

export function StandbyRemoveConfirm({ host, name, busy, onCancel, onConfirm }: { host: string; name: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const ctx = useLeaderHosts();
  const s = useStandbyStop(name);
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
  const note = holds
    ? `It holds ${keeps}. Remove unlocks after a read back: no takeover will start, run or wait.`
    : 'The standby copy stopped: no takeover will start from it. The copy stays there until you delete it.';
  return (
    <SettingsRow
      indent
      className="rh-row-confirm"
      data-testid="rh-standby-remove"
      label={<span id={questionId}>{`Remove ${name}?`}</span>}
      help={
        <span className="rh-leader-lines">
          <span>{note}</span>
          {s.refused && holds && <span className="rh-leader-refused" role="alert" data-testid="rh-standby-remove-refused">{`Can't confirm it is safe to remove ${name}: ${s.refused}. Nothing was stopped.`}</span>}
          {kept.length > 0 && of > 0 && <span data-testid="rh-standby-remove-witness">{`Then ${of - kept.length} of ${of} witnesses are left: losing one more can cost Walnut its permission to write.`}</span>}
        </span>
      }
      onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }}
      control={
        <>
          <SettingsButton id={cancelId} variant="ghost" onClick={onCancel} aria-describedby={questionId} data-testid="rh-standby-remove-cancel">Cancel</SettingsButton>
          {holds && (
            <SettingsButton holdFocus busy={s.busy} busyLabel="Reading back..." reserve={['Read back', 'Read back again']} onClick={() => void s.stop()} aria-describedby={questionId} data-testid="rh-standby-remove-read-back">
              {s.refused ? 'Read back again' : 'Read back'}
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
