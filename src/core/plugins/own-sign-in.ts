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
      return host.os === 'macos' ? { where: 'accounts', words: `On ${host.label}, open System Settings > Internet Accounts, select or add your account, then turn on Calendars` } : null
    // The accounts are added in the Mail app; the plugin's routes are forwarded to the machine that runs it, so the password lands there.
    case 'mail':
    case 'mail-imap':
      return { where: 'row', words: `In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on ${host.label}` }
    default:
      return null
  }
}

const isMail = (pluginId: string): boolean => pluginId === 'mail' || pluginId === 'mail-imap'

/** What stays on the machine that runs Mail, in one sentence (Details), or null for a plugin that keeps nothing of the kind. */
export function placedLimits(pluginId: string, _host: string): string | null {
  if (isMail(pluginId)) return 'Mail accounts, drafts, rules and unsubscribe records stay on the machine that runs it, and a machine it moves to starts empty'
  return null
}

/** What picking a machine stops, said in the menu line of that machine before the person chooses it (starts with a full stop and a space), or ''. */
export function placedMenuWords(pluginId: string): string {
  return isMail(pluginId) ? ". Topics can't send or receive email through Mail while it runs there" : ''
}
