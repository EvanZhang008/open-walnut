/**
 * Whether this process may use the user's own data folder (`~/.open-walnut`) although nothing
 * named it.
 *
 * A checkout's own programs may: the server, the CLI and the scripts run on the default home by
 * design. A script from anywhere else that imports the checkout's modules may not: it meant some
 * other home, and a wrong variable name, a missing one or a folder Walnut does not take would put
 * its made-up data into the real folder without a word. It names its home, the real one too.
 *
 * The compiled app and an npm install are never judged: nobody imports their modules by path.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Folders of a checkout whose files are its own programs. `tests/` is not one: a test names its home. */
const OWN_PROGRAMS = ['src', 'dist', 'scripts', 'bin', 'packages']

/** Names people type for OPEN_WALNUT_HOME: no data folder is chosen by them. */
const WRONG_NAMES = ['WALNUT_HOME', 'OPENWALNUT_HOME']

export interface HomeAsk {
  /** The file that asks: `<checkout>/src/constants.ts`, or a bundle in `<checkout>/dist`. */
  module: string
  /** The program started: `process.argv[1]`. */
  entry: string | undefined
  /** `process.execPath`: only a plain bun or node runs a script. */
  runtime: string
  env: NodeJS.ProcessEnv
  /** The folder it would get. */
  home: string
}

const real = (p: string): string => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
const under = (file: string, dir: string): boolean => file.startsWith(dir + path.sep)

/** The checkout `module` lies in, or null: a git checkout or worktree that holds Walnut's source (a bundle lies up to three folders down). */
function checkoutOf(module: string): string | null {
  let dir = path.dirname(module)
  for (let up = 0; up < 4; up++) {
    dir = path.dirname(dir)
    if (fs.existsSync(path.join(dir, 'src', 'constants.ts'))) return fs.existsSync(path.join(dir, '.git')) ? dir : null
  }
  return null
}

/** Why this process must not start on the default home, or null. */
export function unnamedHomeRefusal(ask: HomeAsk): string | null {
  if (!/^(bun|node)[\d.-]*(\.exe)?$/i.test(path.basename(ask.runtime))) return null
  const root = checkoutOf(ask.module)
  if (!root) return null

  const given = ask.env.OPEN_WALNUT_HOME
  const how = `Name the folder and run it again: OPEN_WALNUT_HOME=<a new folder> <your command> (not one named open-walnut-* in the temp folder), or OPEN_WALNUT_HOME=${ask.home} when you mean the real data.`
  // The right name may be inherited and hold the real folder: the wrong one still says another was meant.
  const wrong = WRONG_NAMES.find((n) => ask.env[n] && path.resolve(ask.env[n]!) !== path.resolve(ask.home))
  if (wrong && (!given || path.resolve(given) === path.resolve(ask.home))) {
    return `Walnut did not start: ${wrong}=${ask.env[wrong]} is set, and Walnut's data folder is OPEN_WALNUT_HOME, so it would have used the real one, ${ask.home}. ${how} With the real one, unset ${wrong} too.`
  }
  if (given && path.resolve(given) === path.resolve(ask.home)) return null

  // A shared node_modules may be a link out of the checkout, so the path as typed counts too.
  const own = (p: string) => OWN_PROGRAMS.some((d) => under(p, path.join(root, d)) || under(p, path.join(real(root), d)))
    || p.split(path.sep).includes('node_modules')
  const entry = ask.entry ? path.resolve(ask.entry) : null
  if (entry && (own(entry) || own(real(entry)))) return null
  const what = given ? `its OPEN_WALNUT_HOME=${given} reads as another run's leftover temp folder` : 'OPEN_WALNUT_HOME is not set'
  return `Walnut did not start: ${entry ?? 'this code'} is not one of Walnut's own programs and ${what}, so it would have used the real data folder, ${ask.home}. ${how}`
}
