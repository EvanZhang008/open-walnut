/**
 * Settings → General, under the app update: the other Mac app of the same release, and the way back.
 * Two presses, as an update has: Download, then Restart to Switch. Shown only where the release has it, and
 * with no button where this macOS is too old for it. Never pressed by anything but the person.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { gatherUnsavedWork, hasAny, UnsavedWorkDialog, type UnsavedWork } from '@/components/common/UnsavedWorkDialog';
import { StableButton } from '@/components/common/HostProblemRows';
import { getEditionChangeError, isChangingEdition } from '@/components/layout/app-update-logic';
import { notifyAppUpdate } from '@/components/layout/useAppUpdateActions';
import { appUpdateBridge, useAppUpdateState, type AppUpdateActionResult } from '@/hooks/useAppUpdate';
import { log } from '@/utils/log';
import { openSessionOnHome } from '@/utils/open-session';
import { draftsSettled } from '@/utils/unsaved-work';
import { SettingsRow } from './SettingsSection';

const LABELS = ['Download', 'Downloading...', 'Restart to Switch', 'Restarting...'];
const WORDS = {
  chromium: { label: 'Use the new Mac app', help: 'Same Walnut on the engine Chrome uses. You can switch back at any time.' },
  swift: { label: 'Go back to the previous Mac app', help: 'Your drafts and settings stay.' },
};

export function MacEditionRow() {
  const state = useAppUpdateState();
  const navigate = useNavigate();
  const [running, setRunning] = useState<'download' | 'restart' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState<UnsavedWork | null>(null);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const other = state?.enabled ? state.otherEdition : null;
  const words = other ? WORDS[other.edition] : null;
  if (!state || !other || !words) return null;
  if (!other.available) return other.minMacos
    ? <SettingsRow label={words.label} help={`It needs macOS ${other.minMacos} or later.`} data-testid="settings-mac-edition-row" /> : null;

  const openHome = (sessionId?: string) => { if (sessionId) openSessionOnHome(sessionId, navigate); else navigate('/'); };
  /** On the row while it is on the screen; a notice once the person went elsewhere. */
  const failed = (message: string) => {
    if (here.current) setError(message);
    else notifyAppUpdate({ kind: 'operation-error', toastReason: 'failure', severity: 'error', persistent: false, title: 'Could not switch the Mac app', body: message, dedupKey: 'mac-edition-failed' });
  };
  const run = async (what: 'download' | 'restart', ask: () => Promise<AppUpdateActionResult>) => {
    if (running) return;
    setRunning(what);
    setError(null);
    try {
      const result = await ask();
      const why = getEditionChangeError(result);
      if (why) failed(why);
      else if (result.completed && !here.current) {
        notifyAppUpdate({ kind: 'hint', toastReason: 'out-of-sight', severity: 'success', persistent: false, title: 'The other Mac app is downloaded', body: 'Restart to Switch is in Settings, General.', dedupKey: 'mac-edition-downloaded' });
      }
    } catch (err) {
      log.warn('app-update', 'changing the Mac app failed', { step: what, error: String(err) });
      failed(err instanceof Error ? err.message : String(err));
    } finally { setRunning(null); }
  };
  const restart = (force: boolean, otherWindows: number) => run('restart', async () => {
    // Other windows saved their drafts during the check, on their own clocks.
    await draftsSettled(1_500, otherWindows > 0);
    return appUpdateBridge.changeEdition(force);
  });
  const press = async () => {
    if (other.step !== 'downloaded') { await run('download', appUpdateBridge.downloadEdition); return; }
    const work = await gatherUnsavedWork('app', openHome);
    if (hasAny(work)) setHeld(work);
    else await restart(work.allChecked, work.otherWindows);
  };

  const downloading = isChangingEdition(state);
  const label = running === 'restart' ? 'Restarting...' : downloading ? 'Downloading...' : other.step === 'downloaded' ? 'Restart to Switch' : 'Download';
  const help = downloading ? `Downloading (${Math.floor(state.downloadPercent ?? 0)}%).`
    : error ?? (state.errorContext === 'change' ? state.message : null)
      ?? (other.step === 'downloaded' ? 'Downloaded. Walnut closes for a few seconds and opens again.'
        : other.didNotStart ? 'It did not start, so this app came back. You can try again.' : words.help);
  return <>
    <SettingsRow label={words.label} help={help} data-testid="settings-mac-edition-row"
      control={<StableButton label={label} labels={LABELS} onClick={() => { void press(); }}
        disabled={running !== null || state.status === 'downloading' || state.status === 'checking'}
        secondary testId="settings-mac-edition-btn" ariaLabel={`${words.label}: ${label}`} />} />
    {held && <UnsavedWorkDialog work={held} verb="restart" onCancel={() => setHeld(null)}
      onAnyway={() => { const { otherWindows } = held; setHeld(null); void restart(true, otherWindows); }} />}
  </>;
}
