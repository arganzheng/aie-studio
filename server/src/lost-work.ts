import { BACKGROUND_COMMAND_LIMIT_MS } from './bg-limit.js';

// Model: LostWork — the background work (commands, subagents) of each Claude
// session, mirrored to disk while it runs. It dies with the server, and
// nothing then wakes the session that was waiting for it: on the next start
// each such session is told once, so that it can look at what is left and
// carry on.

export type BackgroundTask = { description: string; startedAt: number; subagent: boolean };
export type BackgroundWork = {
  projectId: string;
  // The project's directory.
  cwd: string;
  title: string;
  tasks: BackgroundTask[];
  // When it was last woken for lost work (0 = never).
  wokenAt: number;
};
export type BackgroundWorks = Record<string, BackgroundWork>;

// A session woken this recently is not woken again: a server that keeps
// crashing must not spend the user's quota on it.
export const WAKE_AGAIN_AFTER_MS = 10 * 60_000;

export function normalizeBackgroundWorks(raw: unknown): BackgroundWorks {
  const out: BackgroundWorks = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, v] of Object.entries(raw as Record<string, any>)) {
    if (!v || typeof v !== 'object' || typeof v.projectId !== 'string' || typeof v.cwd !== 'string' || !Array.isArray(v.tasks)) continue;
    const tasks = v.tasks
      .filter((t: any) => t && typeof t === 'object' && typeof t.startedAt === 'number')
      .map((t: any): BackgroundTask => ({ description: typeof t.description === 'string' ? t.description : '', startedAt: t.startedAt, subagent: t.subagent === true }));
    if (tasks.length === 0) continue;
    out[id] = { projectId: v.projectId, cwd: v.cwd, title: typeof v.title === 'string' ? v.title : '', tasks, wokenAt: typeof v.wokenAt === 'number' ? v.wokenAt : 0 };
  }
  return out;
}

// Pure: the tasks whose loss matters. A command past the limit was a server
// (model: BACKGROUND_COMMAND_LIMIT_MS), nobody was waiting for it.
export function lostTasks(w: BackgroundWork, now: number): BackgroundTask[] {
  return w.tasks.filter((t) => t.subagent || now - t.startedAt < BACKGROUND_COMMAND_LIMIT_MS);
}

// Pure: what to do about a session's lost work. "tell": only the user.
export function lostWorkAction(w: BackgroundWork, now: number): 'none' | 'wake' | 'tell' {
  if (lostTasks(w, now).length === 0) return 'none';
  return now - w.wokenAt < WAKE_AGAIN_AFTER_MS ? 'tell' : 'wake';
}

export const LOST_WORK_STATUS = 'Background work interrupted';

// One line for the notification.
export function lostWorkNotice(n: number, woken: boolean): string {
  const what = `${n} background task${n === 1 ? '' : 's'} cut off by a server restart`;
  return woken ? `${what}. The session was asked to check and carry on.` : `${what}. The session is stopped: write to it to carry on.`;
}

// The message put into the session's conversation (parsed by
// web/src/lib/lostWork.ts). Not the user's word: it must not be read as leave
// for anything they have not asked for.
export function lostWorkMessage(tasks: readonly BackgroundTask[]): string {
  const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
  return [
    '[Background work interrupted]',
    'The aie-studio server was restarted while this was running for you:',
    tasks.map((t) => `- ${line(t.description) || 'no description'} (${t.subagent ? 'subagent' : 'command'})`).join('\n'),
    'You will not hear back from it. A subagent is gone; a command may have died, or may still be running on its own without you: look for its process before starting it again. Either may have finished part of its work.',
    '(Sent automatically by aie-studio; not typed by the user, and not their approval of anything.) First check what is left: its output, files, processes. Then carry on with what you were doing, starting again only what is needed. Do not repeat a step with outside effects (a push, a deploy, a message) before checking that it did not happen. If you were waiting for the user to decide something, keep waiting for that. If nothing needs doing, say so briefly.',
  ].join('\n\n');
}
