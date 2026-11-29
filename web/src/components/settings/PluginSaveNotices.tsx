/**
 * What the server says about a plugin's settings save (PUT /api/config `notices`: a sign-in saved here
 * for a plugin that runs on another machine does not reach it), shown beside that save, in the page's
 * notice style, and read out as it lands (role="status"). Its owner holds the words, so they belong to
 * the plugin that saved and leave with its page.
 */
import { SettingsNotice } from './SettingsSection';

export function PluginSaveNotices({ notices, onClose }: { notices: readonly string[]; onClose: () => void }) {
  return <>
    {notices.map((words) => (
      <SettingsNotice key={words} kind="warn" role="status" onClose={onClose}>
        <span data-testid="plugin-save-notice">{words}</span>
      </SettingsNotice>
    ))}
  </>;
}

/** The notices of one save's answer, if it has any. */
export function saveNoticesOf(answer: unknown): string[] {
  const notices = (answer as { notices?: unknown } | null | undefined)?.notices;
  return Array.isArray(notices) ? notices.filter((n): n is string => typeof n === 'string') : [];
}
