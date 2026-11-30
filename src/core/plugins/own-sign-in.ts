/**
 * What the person does to sign a plugin in on a machine that signs in on its own (the experiment
 * plugin_backend_on_host, `own` mode: that machine's own sign-in, nothing copied), said per plugin from where
 * its accounts are really added, and what the leader's pages stop reading while the plugin is there. Every
 * sentence is true whether or not a sign-in was made: it names the step, never claims a state (Walnut sees only
 * whether a credential was written, never what a machine's own accounts hold).
 *
 *   `accounts`: its own Accounts area on the plugin's page says it (Calendar), so the Runs on row does not repeat it;
 *   `row`: the plugin's page has no such area, so the Runs on row says it.
 * A plugin with no step named here (a plugin the person installed, ms-todo: where it signs in is not known to Walnut) gets
 * only "Uses H's own sign-in" from the row.
 */

export interface OwnSignInStep {
  where: 'accounts' | 'row'
  /** One sentence, no final full stop. */
  words: string
}

/** How `pluginId` is signed in on a machine of its own, or null when Walnut knows no step to name (an installed plugin, a plugin with no sign-in). */
export function ownSignInStep(pluginId: string, host: { label: string; os: string | null }): OwnSignInStep | null {
  switch (pluginId) {
    // Its events are the calendar accounts of that Mac itself (EventKit); a mail account's calendar rides the mail sign-in.
    case 'calendar':
      return host.os === 'macos' ? { where: 'accounts', words: `Add the account in System Settings > Internet Accounts on ${host.label}, and turn on Calendars` } : null
    // The accounts are added in the Mail app; the plugin's routes are forwarded to the machine that runs it, so the password lands there.
    case 'mail':
    case 'mail-imap':
      return { where: 'row', words: `Add accounts in Mail > Add account: they are kept on ${host.label} only` }
    default:
      return null
  }
}

/** What the leader's own pages stop reading while `pluginId` runs on `host`, in one sentence, or null for a plugin that stops nothing. */
export function placedLimits(pluginId: string, host: string): string | null {
  if (pluginId === 'mail' || pluginId === 'mail-imap') return `While Mail runs on ${host}, Inbox Triage and topic mail do not read its mail`
  return null
}
