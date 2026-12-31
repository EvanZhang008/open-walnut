/** The machine the cloud companion runs on, by the primary's name for it: a small file of its own, for the launch code to ask. */
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import { hasCapability } from '../capabilities.js'
import { isFollower } from '../server-role.js'

/** `host` is the primary's name for the machine this companion runs on: the follower that leads while the primary is away. False on every other server. */
export function isCompanionMachine(host: string | null | undefined): boolean {
  return host === CLOUD_BOX_HOST_ALIAS && isFollower() && hasCapability('backup-leader')
}
