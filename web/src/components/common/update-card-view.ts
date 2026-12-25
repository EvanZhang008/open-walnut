/**
 * The words and tones of the Open Walnut card (NotificationUpdateCard), kept
 * apart from the component so a test pins every state without a DOM, and so
 * the Settings build line can never disagree with the card.
 */
import type { UpdateStatus } from '@/api/update';
import { formatRelative } from '@/contexts/notifications/notification-model';

export interface UpdateCardView {
  /** `unreachable` is quiet (no amber): not reaching npm is not a Walnut problem. */
  tone: 'ok' | 'neutral' | 'update' | 'unreachable';
  statusLabel: string;
  status: string;
  statusClass: '' | 'ok' | 'accent';
  /** A quiet line under the status (where a source checkout lives, when it was checked). */
  note?: string;
  command?: string;
  /** A second way to update this copy (a Homebrew keg that updates itself: `brew upgrade` moves it to the file). */
  brew?: { note: string; command: string };
  /** The button renders only when a check can run here. */
  canCheck: boolean;
}

/** Pure: the words and tones for one status, so a test can pin every state without a DOM. */
export function updateCardView(s: UpdateStatus): UpdateCardView {
  const view = baseView(s);
  return s.brewHint ? { ...view, brew: s.brewHint } : view;
}

function baseView(s: UpdateStatus): UpdateCardView {
  if (!s.enabled) {
    switch (s.reason) {
      case 'source':
        if (s.deploysItself) {
          return { tone: 'neutral', statusLabel: 'Status', status: 'Updates by itself', statusClass: '', note: 'New code goes live on its own; nothing to do here', canCheck: false };
        }
        return {
          tone: 'neutral', statusLabel: 'Status', status: 'Source checkout', statusClass: '',
          note: s.install.sourceDir ? `Updates with git pull in ${s.install.sourceDir}` : 'Updates with git pull', canCheck: false,
        };
      case 'replica':
        return { tone: 'neutral', statusLabel: 'Status', status: 'Cloud replica', statusClass: '', note: 'Updates with the primary console’s deploy', canCheck: false };
      case 'demo':
        return { tone: 'neutral', statusLabel: 'Status', status: 'Walnut Demo', statusClass: '', note: 'Updates with the Walnut you started it from', canCheck: false };
      case 'opted-out':
        return { tone: 'neutral', statusLabel: 'Status', status: 'Check turned off', statusClass: '', note: 'WALNUT_NO_UPDATE_CHECK is set', canCheck: false };
      default:
        return { tone: 'neutral', statusLabel: 'Status', status: 'Not checked', statusClass: '', canCheck: false };
    }
  }
  const nightly = s.channel === 'nightly';
  const checked = s.checkedAt ? `Checked ${formatRelative(s.checkedAt)}${nightly ? ' (nightly channel)' : ''}` : undefined;
  if (s.installed && s.installed !== s.current) {
    return {
      tone: 'update', statusLabel: 'Update', status: `${s.installed} installed`, statusClass: 'accent',
      note: 'Restart Walnut to use it', canCheck: false,
    };
  }
  if (s.available && s.latest) {
    const note = !s.install.updateCommand
      ? `This copy does not update itself; the new version is at ${s.packageUrl}`
      : s.live?.canInstall && s.live.updatesAuto && !s.live.held
        ? 'Installs itself in the background, then restarts once you have been away 10 minutes'
      : s.autoUpdate
        ? 'Installs itself the next time open-walnut web starts, or run the command now'
        : 'Restart Walnut after installing';
    return {
      tone: 'update', statusLabel: 'Update', status: `${s.latest} available${nightly ? ' (nightly)' : ''}`, statusClass: 'accent',
      note,
      ...(s.install.updateCommand ? { command: s.install.updateCommand } : {}),
      canCheck: true,
    };
  }
  if (s.latest) {
    return {
      tone: 'ok', statusLabel: 'Status', status: 'Up to date', statusClass: 'ok',
      note: s.error ? `${checked ?? 'Checked earlier'}; the last check failed (${s.error})` : checked, canCheck: true,
    };
  }
  if (s.error) {
    return { tone: 'unreachable', statusLabel: 'Status', status: 'Registry unreachable', statusClass: '', note: s.error, canCheck: true };
  }
  return { tone: 'neutral', statusLabel: 'Status', status: 'Not checked yet', statusClass: '', canCheck: true };
}
