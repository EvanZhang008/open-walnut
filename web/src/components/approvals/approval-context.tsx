/**
 * The request in the few parts the person decides on (2026-11-11, the user: "summary, say clearly,
 * one sentence ... then is command to run ... 然后那个是哪一个 task 来的 ... 其他的就没必要吧"):
 * the asker's sentence on top (the dialog's body, ApprovalPrompts), then the command that runs,
 * the task that asked as a link, and the exact detail folded under them. What the session said
 * before it asked, its goal, its last steps and the folder are left out: they read as noise, and
 * the task link opens all of it.
 */
import { useOpenTask } from '@/hooks/useOpenTask';
import { taskPath } from '@/utils/task-path';
import { ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import type { Approval } from '@/api/approvals';
import { HostWordLine } from './approval-marks';

/**
 * The asking task's name as a task link: a click opens it the way every task link does, on Home
 * with its session column open, from any page or a full-screen sheet (2026-11-06, the user: "It
 * doesn't make me able to click and jump to that task"). An open dialog closes itself when a task
 * opens (ApprovalDialog); the card stays in its corner. A modifier click opens it in a new tab.
 */
export function AskerLink({ a, label }: { a: Approval; label: string }) {
  const openTask = useOpenTask();
  const id = a.requester.taskId!;
  const onClick = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); e.stopPropagation(); openTask(id);
  };
  return (
    <a className="task-link approval-task-link" data-task-id={id} data-testid="approval-task-link" href={taskPath(id)} title="Open the task that asked"
      onClick={onClick}><span className="approval-task-link-label">{label}</span><span className="approval-task-link-go" aria-hidden="true">{'\u2060'}<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span></span></a>
  );
}

/** A single-use approval's detail is its envelope: the person reads the exact context it carries (`bound`), laid out when it is JSON. */
export function detailText(a: Approval): { text?: string; bound: boolean } {
  if (!a.detail) return { bound: false };
  let text = a.detail;
  let bound = false;
  if (a.singleUse) {
    try {
      const env = JSON.parse(a.detail) as { version?: string; context?: unknown };
      if (env.version === 'walnut-single-use-v1' && typeof env.context === 'string') { text = env.context; bound = true; }
    } catch { /* shown as it is */ }
  }
  return { text: prettyJson(text), bound };
}

/** A one-line JSON object or list, indented so its fields read one per line; any other text as it is. */
export function prettyJson(text: string): string {
  const t = text.trim();
  if (!(t.startsWith('{') && t.endsWith('}')) && !(t.startsWith('[') && t.endsWith(']'))) return text;
  try {
    const value = JSON.parse(t);
    // Laid out only when nothing is lost: a repeated key or a number past 2^53 shows as it was sent.
    return JSON.stringify(value) === t ? JSON.stringify(value, null, 2) : text;
  } catch { return text; }
}


/** A Git operation's own fields (the Git gate's context, `walnut-git-operation-v1`), when the request carries one. */
export interface GitOperation { repository: string; operation?: string; remote?: string; branch?: string; commitSha?: string }

export function gitOperation(a: Approval): GitOperation | null {
  const { text, bound } = detailText(a);
  if (!bound || !text) return null;
  try {
    const c = JSON.parse(text) as Record<string, unknown>;
    if (c.version !== 'walnut-git-operation-v1' || typeof c.repository !== 'string' || !c.repository) return null;
    const ref = typeof c.remoteRef === 'string' ? c.remoteRef : undefined;
    return {
      repository: c.repository,
      operation: typeof c.operation === 'string' ? c.operation : undefined,
      remote: typeof c.remote === 'string' ? c.remote : undefined,
      branch: ref ? ref.replace(/^refs\/heads\//, '') : undefined,
      commitSha: typeof c.commitSha === 'string' ? c.commitSha : undefined,
    };
  } catch { return null; }
}

/** A path with its home folder said as `~` (`/Users/u`, `/home/u`, `/local/home/u`): the rest is what tells folders apart. */
export function shortPath(p: string): string {
  // Not a person's home: macOS's shared and guest folders, Homebrew's Linux prefix.
  return p.replace(/^(?:\/local)?\/home\/(?!linuxbrew(?:\/|$))[^/]+(?=\/|$)|^\/Users\/(?!(?:Shared|Guest)(?:\/|$))[^/]+(?=\/|$)|^\/root(?=\/|$)/, '~');
}

/** The machine a request came from, said for the person: this one is "this computer", another by its display name. */
export function hostWords(a: Approval, hostName: string): string {
  return a.requester.local ? 'this computer' : hostName;
}

/** The sentence the Git gate writes for a push (its own words for what the Repo line shows). */
function gatePushSentence(git: GitOperation): string {
  return `Push commit ${(git.commitSha ?? '').slice(0, 7)} to ${git.remote ?? ''} ${git.branch ?? ''} in ${git.repository.split('/').pop() ?? ''}`;
}

/** The second line: where it acts, said as a path (the repository and the branch it pushes to, else the folder it ran in) and the machine. */
function whereLine(a: Approval, git: GitOperation | null, hostName: string): { label: string; text: string } {
  const host = hostWords(a, hostName);
  if (git) return { label: 'Repo', text: `${shortPath(git.repository)}${git.branch ? ` → ${git.branch}` : ''} (${host})` };
  if (a.requester.cwd) return { label: 'Folder', text: `${shortPath(a.requester.cwd)} (${host})` };
  return { label: 'Host', text: host };
}

/**
 * The words on top of the dialog: what the step does and why, in full (2026-11-14, the user:
 * "Broi..... I need the summary AI write"). The asker's own line and its own why when it gave one;
 * else the summary Walnut wrote from the asking session (summary.ts on the server), with the
 * request's line under the two lines when it says more; until that arrives, the request's line.
 */
export function summaryOf(a: Approval): { text: string; by: 'walnut' | 'asker'; why?: string; words?: string } {
  const c = a.context ?? {};
  // Walnut's own asks say the request in words in their detail (store.ts detailRole): part of the summary.
  const words = wordsOf(a);
  if (c.summary && c.whyFrom !== 'asker') return { text: c.summary, by: 'walnut', ...(words ? { words } : {}) };
  return { text: a.what, by: 'asker', ...(c.why && c.whyFrom === 'asker' ? { why: c.why } : {}), ...(words ? { words } : {}) };
}

/**
 * What every place with Approve and Deny shows above them, whole (2026-11-14, the user:
 * "summayr一直都显示不需要点detail detail只是xommend detail啥的"): the lead (summaryOf), the asker's
 * own why, and under Walnut's summary the request's own line, the one approved. The request in
 * words (wordsOf) is read whole too, by ApprovalDetail; only a technical detail waits in Details.
 * tests/web/approval-lead-guard.test.ts fails on a place that answers without it.
 */
export function leadLines(a: Approval): { text: string; why?: string; request?: string } {
  const lead = summaryOf(a);
  const request = lead.by === 'walnut' && a.what.trim() && a.what.trim() !== lead.text.trim() ? a.what : undefined;
  return { text: lead.text, ...(lead.why ? { why: lead.why } : {}), ...(request ? { request } : {}) };
}

/**
 * An approval's words on a task's Action needed card (ActionNeeded.tsx), where Approve and Deny sit
 * beside them: the lead as its question, and under it the asker's why or the request's own line,
 * then the request in words, whole. Until the store holds the approval, the item's own words.
 */
export function approvalAskWords(a: Approval | undefined, item: { summary: string; detail?: string }): { question: string; detail?: string } {
  if (!a) return { question: item.summary, ...(item.detail ? { detail: item.detail } : {}) };
  const lead = leadLines(a);
  const same = (x: string) => x.replace(/\s+/g, ' ').replace(/[\s.。!！?？]+$/g, '').trim();
  // The words once: never again when they say what a line above says.
  const words = wordsOf(a);
  const said = words && ![lead.text, lead.request ?? ''].some((x) => same(x) === same(words)) ? words : undefined;
  const under = [lead.why, lead.request, said].filter((x): x is string => !!x?.trim());
  return { question: lead.text, ...(under.length ? { detail: under.join('\n') } : {}) };
}

/** The detail when it is the request in words (shown whole with the summary), else undefined. */
export function wordsOf(a: Approval): string | undefined {
  return a.detailRole === 'summary' && !a.singleUse && a.detail?.trim() ? a.detail : undefined;
}

/**
 * The detail that waits in Details: only a technical one (a command's context, a diff, a single-use
 * envelope), never the request in words (2026-11-14, the user: "summayr一直都显示不需要点detail
 * detail只是xommend detail啥的").
 */
export function technicalDetail(a: Approval): { text?: string; bound: boolean } {
  return wordsOf(a) ? { bound: false } : detailText(a);
}

/**
 * The dialog's body (2026-11-12, the user on a Git push dialog: "I just need to know which task and
 * which path right.. this si confuing"): the summary on top, then two lines read at a glance, the
 * task that asked (a link) and where it acts (the repo and branch, or the folder, and the machine),
 * a warning only when one is due, and everything else (the command, what started it, the exact
 * detail) in one Details fold, closed. One layout for every kind of approval.
 */
export function ApprovalContextRows({ a, hostName }: { a: Approval; hostName: string }) {
  const r = a.requester;
  const c = a.context ?? {};
  const git = gitOperation(a);
  const where = whereLine(a, git, hostName);
  const command = r.command || r.ranBy;
  const outside = [r.process ? `run by ${r.process}` : '', r.user ? `as ${r.user}` : ''].filter(Boolean).join(' ');
  const detail = technicalDetail(a);
  const summary = summaryOf(a);
  // Under Walnut's summary, the request's own line when it says more: the Git gate's push sentence
  // ("Push commit … to origin mainline in meta-fresh") says again what the Repo line says, so it is left out.
  const asks = summary.by === 'walnut' && a.what !== summary.text
    && !(git && git.operation === 'push' && git.branch && a.what === gatePushSentence(git)) ? a.what : '';
  // What Walnut read from the process table, when it differs from the command the asker named: a sign
  // of who really asks, so it stays above the fold (a single-use approval binds the real operation instead).
  const ranByDiffers = !a.singleUse && !!r.command && !!r.ranBy && r.ranBy !== r.command;
  return (
    <div className="approval-context" data-testid="approval-context">
      <div className="approval-summary" data-testid="approval-dialog-summary" data-by={summary.by}>
        {/* The request's own line keeps its id (approval-asks); Walnut's summary says who wrote it. */}
        <p className={`approval-summary-text${summary.by === 'asker' ? ' approval-asks' : ''}`} data-testid={summary.by === 'asker' ? 'approval-asks' : 'approval-ai-summary'}>{summary.text}</p>
        {summary.why ? <p className="approval-summary-why" data-testid="approval-why">{summary.why}</p> : null}
        {summary.words ? <p className="approval-summary-words" data-testid="approval-summary-words">{summary.words}</p> : null}
        {summary.by === 'walnut' ? <span className="approval-summary-by" data-testid="approval-summary-by">Walnut’s summary of the task’s session: the lines below are what you approve</span> : null}
      </div>
      <div className="approval-field" data-testid="approval-task">
        <span className="approval-field-label">Task</span>
        <span className="approval-field-value">
          {r.taskId
            ? <AskerLink a={a} label={r.taskTitle || 'Its task'} />
            : <span className="approval-unknown">{`A script with no task${outside ? `, ${outside}` : ''}`}</span>}
          {/* Under the task's name, in its column: the name is its host's word. */}
          <HostWordLine a={a} hostName={hostWords(a, hostName)} />
        </span>
      </div>
      <div className="approval-field" data-testid="approval-where">
        <span className="approval-field-label">{where.label}</span>
        <span className="approval-field-value approval-where" title={git?.repository ?? r.cwd}>{where.text}</span>
      </div>
      {asks ? (
        <div className="approval-field">
          <span className="approval-field-label">Asks</span>
          <span className="approval-field-value approval-asks" data-testid="approval-asks">{asks}</span>
        </div>
      ) : null}
      {r.taskId && r.identity === 'unverified' ? (r.check === 'outside' ? (
        <div className="approval-warn" data-testid="approval-outside" role="note">
          Not sent from inside this task’s session: the asking process runs outside it.
        </div>
      ) : (
        <div className="approval-unknown approval-unchecked" data-testid="approval-unchecked" role="note">
          Walnut could not check that this came from the task’s session.
        </div>
      )) : null}
      {ranByDiffers ? (
        <div className="approval-warn approval-ran-by" data-testid="approval-ran-by" role="note" title="Read by Walnut from this machine’s process list">
          Started by <code>{r.ranBy}</code>, not by the command it names.
        </div>
      ) : null}
      {command || detail.text ? (
        <details className="approval-detail approval-details" data-testid="approval-detail">
          <summary>Details</summary>
          <div className="approval-details-body">
            {command ? (
              <div className="approval-part">
                <div className="approval-part-label">Command</div>
                <code className="approval-command" data-testid="approval-command">{command}</code>
              </div>
            ) : null}
            {detail.text ? (
              <div className="approval-part">
                <div className="approval-part-label">{detail.bound ? 'Exact detail (used once)' : 'Detail'}</div>
                <pre className="approval-detail-text">{detail.text}</pre>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}
