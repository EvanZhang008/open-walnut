/**
 * "Moving your main Walnut to <host>": a leader switch under the row of the host it goes to (Settings > Remote Hosts),
 * while it runs and for an hour after it rolled back or was refused (switch-model.ts has the words). Its steps in their
 * order, each done, now or still to come. One cancel key, "Request cancellation", only while the server reads the switch
 * as one a cancel still rolls back; a switch that stopped before its commit offers "Recheck and resume" (the job's
 * resume, which checks again and goes on only if it is safe) where the last readiness check found the way back, else
 * the command; one that stopped after it offers "Finish the switch". A refusal is shown as the server or the job wrote it, never retried.
 * Off this machine (a phone) it only reads.
 */
import { useEffect, useRef, useState } from 'react';
import { cancelLeaderSwitch, resumeLeaderSwitch } from '@/api/leader-hosts';
import { NoticeStatus, type NoticeTone } from '@/components/common/NoticeCard';
import { focusLanded } from '@/utils/focus-landed';
import { log } from '@/utils/log';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import { useLeaderHosts } from './LeaderHostsContext';
import { switchEnded, type SwitchStepRow, type SwitchView } from './switch-model';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const STEP_WORD: Record<SwitchStepRow['state'], { word: string; tone: NoticeTone }> = {
  now: { word: 'Now', tone: 'live' },
  done: { word: 'Done', tone: 'ok' },
  next: { word: 'Not yet', tone: 'muted' },
};

type Busy = 'cancel' | 'resume' | 'finish' | 'connection';

export function SwitchPanel({ view, name, onClosed }: { view: SwitchView; name: string; /** After Close: the focus back on the row's More. */ onClosed?: () => void }) {
  const ctx = useLeaderHosts();
  const head = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { requestAnimationFrame(() => focusLanded(head.current)); }, []);
  const facts = ctx?.facts ?? null;
  if (!ctx || !facts) return null;
  const { names, refresh, dismissSwitch } = ctx;
  const ended = switchEnded(view);
  const title = ended ? `The switch to ${name}` : `Moving your main Walnut to ${name}`;

  const run = async (what: Busy) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      if (what === 'cancel') await cancelLeaderSwitch();
      // The job's resume checks again and goes on only if it is safe (finish: it only goes forward).
      else if (what === 'resume' || what === 'finish') await resumeLeaderSwitch();
      await refresh();
    } catch (err) {
      log.debug('leader-switch', 'window action failed', { what, error: messageOf(err) });
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };
  const close = () => { dismissSwitch(facts.switch?.id ?? null); onClosed?.(); };
  const key = (what: Busy, label: string, busyLabel: string, variant: 'default' | 'danger' = 'default') => (
    <SettingsButton
      holdFocus
      busy={busy === what}
      busyLabel={busyLabel}
      reserve={[label, busyLabel]}
      variant={variant}
      disabled={!!busy && busy !== what}
      data-testid={`rh-switch-${what}`}
      onClick={() => void run(what)}
    >
      {label}
    </SettingsButton>
  );
  return (
    <div className="rh-details rh-leader-panel" data-testid="rh-switch-panel" data-host={view.host} data-switch-phase={view.phase} role="region" aria-label={title}>
      <div className="rh-details-head" data-fit-header="">
        <span ref={head} tabIndex={-1} className="rh-details-name wn-title" data-fit-title="" data-testid="rh-switch-title">{title}</span>
        {ended && <SettingsButton onClick={close} data-testid="rh-switch-close" aria-label={`Close the switch to ${name}`}>Close</SettingsButton>}
      </div>
      <DetailsPart id="switch" title="Switch" defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-switch-rows" aria-busy={view.phase === 'running' || view.phase === 'starting'}>
            <SettingsRow
              label={view.word}
              help={<span className="rh-leader-head" data-tone={view.tone} data-testid="rh-switch-head" role="status">{view.text}</span>}
              control={
                <span className="settings-addons-inline">
                  {view.cancel === 'offer' && key('cancel', 'Request cancellation', 'Requesting...', 'danger')}
                  {view.cancel === 'asked' && <NoticeStatus tone="live" whole>Requested</NoticeStatus>}
                  {view.resume === 'recheck' && key('resume', 'Recheck and resume', 'Checking...')}
                  {view.finish && key('finish', 'Finish the switch', 'Finishing...')}
                  {view.phase === 'no-update' && key('connection', 'Check connection', 'Checking...')}
                </span>
              }
            >
              {view.help && <span className="rh-leader-note" data-testid="rh-switch-help">{view.help}</span>}
              {view.command && (
                <span className="rh-leader-note" data-testid="rh-switch-command">On {names.localWords}: <code>{view.command}</code></span>
              )}
              {facts.canAct === false && !ended && (
                <span className="rh-leader-note" data-testid="rh-switch-read-only">This window only reads: the switch is run from Walnut on {names.localWords}.</span>
              )}
              {error && <span className="rh-leader-note" role="status" data-testid="rh-switch-error">{error}</span>}
            </SettingsRow>
            {view.steps.map((s) => (
              <SettingsRow
                key={s.key}
                data-testid={`rh-switch-step-${s.key}`}
                data-step-state={s.state}
                label={s.title}
                control={<NoticeStatus tone={STEP_WORD[s.state].tone} whole>{STEP_WORD[s.state].word}</NoticeStatus>}
              />
            ))}
          </div>
        )}
      </DetailsPart>
    </div>
  );
}
