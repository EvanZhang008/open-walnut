/**
 * Who a plugin's own op call is: an App the user installed, named as such, never "an unidentified
 * process". A session reading a message from it (a role change, a move to another problem) must
 * know it is the App the person works in, not some program on the host: a session may refuse a role
 * change that reads as coming from an unidentified process.
 *
 * Two kinds of call are an App's:
 *   - its server half (server-api.ts callPluginOp stamps `plugin:<id>` as its caller): pluginCallerName;
 *   - its background job on a host, once that host's daemon vouched for it (plugin-jobs/job-caller.ts
 *     vouchedPluginJob; the call itself stays the anonymous `external`): jobAppSender. A job only named
 *     by its headers is not one: anyone can write them. A vouched job's task_send must
 *     name its App too, or a session treats its message as one from an unidentified process.
 */

import { isExternalCallerSid } from '../../providers/gateway-core.js'

const PREFIX = 'plugin:'
const names = new Map<string, string>()

/** The plugin's display name, set as its API is built. */
export function notePluginName(pluginId: string, name: string): void {
  names.set(pluginId, name)
}

/** An App's display name by its plugin id (the id itself until its API is built). */
export function pluginAppName(pluginId: string): string {
  return names.get(pluginId) ?? pluginId
}

/** The App's name when `callerSid` is a plugin's own call, else undefined. */
export function pluginCallerName(callerSid: string | undefined): string | undefined {
  if (!callerSid?.startsWith(PREFIX)) return undefined
  const id = callerSid.slice(PREFIX.length)
  return id ? pluginAppName(id) : undefined
}

/** A caller id that names a session: neither none, nor an outside program, nor an installed App. */
export function namesSession(callerSid: string | undefined): callerSid is string {
  return !!callerSid && !isExternalCallerSid(callerSid) && !callerSid.startsWith(PREFIX)
}

/** The envelope sender fields of a vouched job (peers/envelope-kit.ts EnvelopeSender `app` + `appJob`). */
export function jobAppSender(job: { plugin: string; job: string }): { app: string; appJob: string } {
  return { app: pluginAppName(job.plugin), appJob: job.job }
}
