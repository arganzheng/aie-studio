import { isBookkeepingResult } from '../child-sessions.js';
import { describe, expect, it } from 'vitest';
import { BACKGROUND_COMMAND_LIMIT_MS } from '../bg-limit.js';
import { WAKE_AGAIN_AFTER_MS, lostTasks, lostWorkAction, lostWorkMessage, normalizeBackgroundWorks, type BackgroundWork } from '../lost-work.js';

const now = 100_000_000;
const work = (over: Partial<BackgroundWork> = {}): BackgroundWork => ({
  projectId: 'p', cwd: '/p', title: 'T', wokenAt: 0, tasks: [{ description: 'build', startedAt: now - 1000, subagent: false }], ...over,
});

describe('lostWorkAction', () => {
  it('wakes a session whose work was cut off', () => expect(lostWorkAction(work(), now)).toBe('wake'));
  it('leaves one alone that only ran a server', () => {
    const w = work({ tasks: [{ description: 'dev', startedAt: now - BACKGROUND_COMMAND_LIMIT_MS, subagent: false }] });
    expect(lostWorkAction(w, now)).toBe('none');
    // A subagent has no such limit.
    expect(lostTasks({ ...w, tasks: [{ ...w.tasks[0], subagent: true }] }, now)).toHaveLength(1);
  });
  it('does not wake it again soon after', () => {
    expect(lostWorkAction(work({ wokenAt: now - WAKE_AGAIN_AFTER_MS + 1 }), now)).toBe('tell');
    expect(lostWorkAction(work({ wokenAt: now - WAKE_AGAIN_AFTER_MS }), now)).toBe('wake');
  });
});

describe('normalizeBackgroundWorks', () => {
  it('drops what it cannot read', () => {
    expect(normalizeBackgroundWorks(null)).toEqual({});
    expect(normalizeBackgroundWorks({ a: { projectId: 'p', cwd: '/p', tasks: [] }, b: 1, c: { tasks: [{ startedAt: 1 }] } })).toEqual({});
    expect(normalizeBackgroundWorks({ s: work() })).toEqual({ s: work() });
  });
});

describe('lostWorkMessage', () => {
  it('lists the tasks, one line each, and is not the user speaking', () => {
    const t = lostWorkMessage([{ description: 'a\nb', startedAt: 1, subagent: false }, { description: 'Review', startedAt: 1, subagent: true }]);
    expect(t.startsWith('[Background work interrupted]\n\n')).toBe(true);
    expect(t).toContain('- a b (command)\n- Review (subagent)');
    expect(t).toContain('may still be running on its own');
    expect(t).toContain('not typed by the user, and not their approval');
  });
});

describe('isBookkeepingResult', () => {
  it('is the empty result a resume yields for a task that died, only', () => {
    const origin = { kind: 'task-notification' };
    expect(isBookkeepingResult({ num_turns: 0, origin })).toBe(true);
    expect(isBookkeepingResult({ num_turns: 1, result: 'ok', origin })).toBe(false);
    expect(isBookkeepingResult({ num_turns: 0 })).toBe(false); // /compact
  });
});
