/**
 * What an engine switch records of the work and the engine records it carried (task-work.ts,
 * engine-records.ts), apart from the code that moves them.
 */

// What a pack and a set-up answer, as transfer-stays-core.ts and transfer-refs-core.ts type it. Those run in the
// process manager and read node:fs types, which the web type check must not; the compiler compares the two shapes
// where an answer is kept on a MovedPiece (task-work.ts).
export type StayWhy = 'secret' | 'ignored' | 'rebuild' | 'large' | 'failed';
export interface Stay { why: StayWhy; count: number; bytes?: number; sample: string[]; note?: string }
export interface SharedRefs { of: string; branches: number; stashes: number }
export interface SetUpRefs { branches: string[]; beside: string[]; stashes: number; failed?: string }

export interface WorkPiece {
  kind: 'repo' | 'files' | 'checkout';
  /** On the source host. */
  source: string;
  /** Under the task directory on the target ('' = the task directory itself). */
  rel: string;
  own?: MovedPiece['own'];
}

/** A repository the move left on its source host, as it was packed (its HEAD and workPrint). */
export interface LeftCopy {
  path: string; head: string; print?: string;
  /** Where it was set up on the host it moved to. */
  to?: string;
  /** Files in it that never went (keys, files past the size cap): a return leaves them where they are. */
  stayed?: string[];
  /** Its folder on the host the task runs on now, through every move since (leftCopiesOn). */
  now?: string;
}

export interface MovedPiece {
  kind: WorkPiece['kind'];
  source: string;
  dest: string;
  /** Set up on the target by its daemon; false = the new session follows `steps`. */
  applied: boolean;
  branch?: string | null;
  head?: string | null;
  /** Commits that rode in the bundle. */
  commits?: number;
  /** Uncommitted tracked changes rode (a patch). */
  changes?: boolean;
  untracked?: number;
  /** Files of a shared checkout that are not this task's and stayed. */
  leftOut?: { count: number; sample: string[] };
  /** `files` out of a folder never copied whole (a home folder): only these, the ones the task wrote there. */
  own?: { count: number; sample: string[] };
  /** What of it stayed on the old host, and why. */
  stays?: Stay[];
  sharedRefs?: SharedRefs;
  /** Its other branches and stashes, as they were set up. */
  refs?: SetUpRefs;
  bytes: number;
  error?: string;
  /** The new session's steps when the target did not set it up. */
  steps?: string;
  /** The source checkout's print when packed (transfer-pack-core.ts workPrint): with `head`, tells a rerun the pack is the same. */
  print?: string;
  /** Set up in the copy it left on the target (a move back), not in a new folder. */
  into?: boolean;
  /** `into`: the uncommitted files that copy still held from when the work left are kept in a git stash there. */
  setAside?: boolean;
  /** That copy was there but changed since the work left it: it stayed as it was, and the work went to `dest`. */
  intoRefused?: { dest: string; why: string };
}

/** What a move carried of the engine's records (Task.engine_switch.records). */
export interface EngineRecordsCarry {
  /** The archive on the target: the raw transcript, its sidecar, the task list, pictures. */
  archive?: string;
  memory?: { dir: string; files: number; placed: number; same: number; setAside: string[]; verified: boolean;
    /** Into Walnut's data folder, whose notes other sessions share: what came and differed, kept beside theirs. */
    beside?: string[] };
  transcript?: { path: string; bytes: number; sha256?: string };
  /**
   * The second tier: the copy of the transcript the new session forks, under the new folder's engine name; `asOf`, from a
   * lost host's standby copy, is that copy's newest entry.
   */
  resumed?: { path: string; asOf?: string };
  /** Why the second tier was asked for and did not happen (the move goes on as text). */
  resumeRefused?: string;
  sidecar?: { files: number; bytes: number };
  tasks?: { files: number; open: string[] };
  plans?: string[];
  images?: Array<{ from: string; to: string }>;
  crons?: { durable?: { from: string; to: string; carried: boolean }; session: string[] };
  /** What did not come, in plain words. */
  missed: string[];
  /** The same pieces by kind (and name when one has it), for a reader that names them (Settings' agent move card,
   *  org/agents-follow.ts). One sentence of `missed` may name two; absent on a record written before it. */
  missedPieces?: MissedPiece[];
  /** When the memory this move had left was looked for again on the old host, once (left-memory.ts). */
  memoryLate?: string;
}

/** One piece of Claude Code's records that did not come. `rest`: the carry broke off, so the rest of them stayed. */
export interface MissedPiece {
  kind: 'memory' | 'transcript' | 'subagents' | 'tasks' | 'plan' | 'picture' | 'scheduled' | 'rest';
  name?: string;
}
