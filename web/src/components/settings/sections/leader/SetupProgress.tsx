/**
 * After a setup was saved (SetupPanel.tsx), in the product's order: "Setup" (1. Settings saved, 2. Restart Walnut to
 * load the permission, with its key when this server can restart itself, 3. Set up the witnesses, with Retry when one
 * is missing, and Undo setup while none is set up), "First copy, beside it" (its progress, a stop with Retry), and once
 * both are done "Next": Standby ready, with Check readiness (a copy that is ready is not yet a switch that can go).
 */
import { useEffect, useRef, useState } from 'react';
import { restartForSetup, retrySetupCopy, retrySetupWitnesses, undoSetup } from '@/api/leader-hosts';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { log } from '@/utils/log';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import { useLeaderHosts } from './LeaderHostsContext';
import { setupSteps, type StepWords } from './setup-model';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const ACTION_LABEL: Record<NonNullable<StepWords['action']>, { label: string; busy: string }> = {
  restart: { label: 'Restart Walnut', busy: 'Restarting...' },
  'retry-witnesses': { label: 'Retry', busy: 'Setting up...' },
  'retry-copy': { label: 'Retry', busy: 'Starting...' },
  'check-readiness': { label: 'Check readiness', busy: 'Checking...' },
  undo: { label: 'Undo setup', busy: 'Undoing...' },
};

/** A restart that has not brought a new server after this long is said so, and its key can be pressed again. */
const RESTART_WAIT_MS = 120_000;

export function SetupProgress({ host, name }: { host: string; name: string }) {
  const ctx = useLeaderHosts();
  const [busy, setBusy] = useState<StepWords['action'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The server's start time when Restart Walnut was pressed: a new one (or none after RESTART_WAIT_MS) ends the wait.
  const restartFrom = useRef<number | null>(null);
  const startedAt = ctx?.facts?.setup?.startedAt ?? null;
  useEffect(() => {
    if (busy !== 'restart') return undefined;
    if (restartFrom.current !== null && startedAt !== null && startedAt !== restartFrom.current) { setBusy(null); return undefined; }
    const t = setTimeout(() => { setBusy(null); setError('Walnut has not started again after 2 minutes: quit Walnut and open it again.'); }, RESTART_WAIT_MS);
    return () => clearTimeout(t);
  }, [busy, startedAt]);
  if (!ctx?.facts?.setup?.record) return null;
  const { facts, names, refresh, setOpen, check } = ctx;
  const { steps, copy, ready, undo } = setupSteps(facts, facts.setup!, name, names);
  // A key that went away with its step (the restart, once the new server loaded the permission) is busy no more.
  const shown = new Set([...steps, copy, ...(undo ? [undo] : [])].map((s) => s.action));
  const busyNow = busy && shown.has(busy) ? busy : null;

  const run = async (action: NonNullable<StepWords['action']>) => {
    if (busyNow) return;
    setBusy(action);
    setError(null);
    try {
      if (action === 'restart') { restartFrom.current = startedAt; await restartForSetup(); }
      else if (action === 'undo') {
        const r = await undoSetup();
        if (r.restart === 'needed') setError(r.why ?? 'Quit Walnut and open it again: it still runs the permission it loaded.');
      }
      else if (action === 'retry-witnesses') await retrySetupWitnesses();
      else if (action === 'retry-copy') await retrySetupCopy();
      else { setOpen(host); void check(host); return; }
      await refresh();
    } catch (err) {
      log.debug('leader-setup', 'step failed', { action, error: messageOf(err) });
      setError(messageOf(err));
      if (action === 'restart') setBusy(null);
    } finally {
      // A restart keeps its busy words until the page reads the new server (or RESTART_WAIT_MS passed).
      if (action !== 'restart') setBusy(null);
    }
  };
  const row = (w: StepWords, testId: string) => (
    <SettingsRow
      key={testId}
      data-testid={testId}
      data-step-word={w.word || 'action'}
      label={w.title}
      help={<span className="rh-leader-line">{w.line}</span>}
      control={
        <span className="settings-addons-inline">
          {w.word && <NoticeStatus tone={w.tone} whole>{w.word}</NoticeStatus>}
          {w.action && (
            <SettingsButton
              holdFocus
              busy={busyNow === w.action}
              busyLabel={ACTION_LABEL[w.action].busy}
              reserve={[ACTION_LABEL[w.action].label, ACTION_LABEL[w.action].busy]}
              variant={w.action === 'undo' ? 'danger' : 'default'}
              data-testid={`rh-setup-action-${w.action}`}
              onClick={() => void run(w.action!)}
            >
              {ACTION_LABEL[w.action].label}
            </SettingsButton>
          )}
        </span>
      }
    />
  );
  return (
    <>
      <DetailsPart id="setup-steps" title="Setup" defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-setup-steps">
            {steps.map((s, i) => row(s, `rh-setup-step-${i + 1}`))}
            {undo && row(undo, 'rh-setup-undo')}
            {error && <p className="rh-leader-note" role="status" data-testid="rh-setup-error">{error}</p>}
          </div>
        )}
      </DetailsPart>
      <DetailsPart id="setup-copy" title="First copy, beside it" defaultOpen>
        {() => <div className="rh-leader-rows" data-testid="rh-setup-copy">{row(copy, 'rh-setup-first-copy')}</div>}
      </DetailsPart>
      {ready && (
        <DetailsPart id="setup-next" title="Next" defaultOpen>
          {() => (
            <div className="rh-leader-rows" data-testid="rh-setup-next">
              {row({ title: 'Standby ready', line: 'The witnesses are read back and the copy is verified. Whether a switch can go is its own check.', word: '', tone: 'ok', action: 'check-readiness' }, 'rh-setup-ready')}
            </div>
          )}
        </DetailsPart>
      )}
    </>
  );
}
