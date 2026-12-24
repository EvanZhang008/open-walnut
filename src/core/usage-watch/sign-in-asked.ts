/**
 * Whether the user is already asked to sign in again on a machine: an open letter names it
 * (human-inbox/credential-ask.ts: one machine's sign-in is one ask, whatever its kind). A renewal
 * takes the machine out of its letter (sign-in-renewed.ts), so no letter means the sign-in is back,
 * or that nobody asks for it: then a tool that still fails for it is a fault somebody must hear of.
 */
export async function signInAsked(host: string): Promise<boolean> {
  const { openLettersShared } = await import('../human-inbox/store.js')
  const { credentialAskContext, credentialScopes } = await import('../human-inbox/credential-ask.js')
  const asked = (await openLettersShared()).flatMap((l) => (l.credentialAsk ? credentialScopes(l.credentialAsk).map((s) => s.host) : []))
  if (!asked.length) return false
  // Another name of the same machine (its own row after a leader switch) is that machine.
  const { canonical } = await credentialAskContext()
  const own = await canonical(host)
  for (const h of asked) if (h === own || (await canonical(h)) === own) return true
  return false
}
