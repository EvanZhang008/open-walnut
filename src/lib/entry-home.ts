/**
 * HOME for a Walnut started without one (a system unit that names no User=, `env -i`, a bare
 * container exec): the account's own, from its passwd entry. Imported by the program's entries before
 * any module that reads HOME.
 *
 * Node and bun answer os.homedir() from passwd when HOME is unset, so the data home was right all
 * along, while everything that reads $HOME was not: the process manager's files went to /tmp and its
 * streams to /root, so the server served and no session ever answered (2026-12-30, a released 0.6.53).
 */
import { fillHome } from './account-env.js'

fillHome()
