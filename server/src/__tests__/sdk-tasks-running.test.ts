import { describe, expect, it } from 'vitest';
import { applyTaskEvent, runningTasks, type SdkTask } from '../sdk-session.js';

describe('runningTasks', () => {
  it('lists the tasks still running, for the client', () => {
    const tasks = new Map<string, SdkTask>();
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_started', task_id: 'b1', description: 'npm test', is_backgrounded: true });
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_started', task_id: 'a1', description: 'Review the post', subagent_type: 'general-purpose' });
    expect(runningTasks(tasks)).toEqual([
      { taskId: 'b1', description: 'npm test', subagent: false },
      { taskId: 'a1', description: 'Review the post', subagent: true },
    ]);
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' });
    expect(runningTasks(tasks).map((t) => t.taskId)).toEqual(['a1']);
  });
});

import { handedOutActivity, runningSubagents } from '../sdk-session.js';

describe('runningSubagents', () => {
  const started = (task_id: string, extra: Record<string, unknown> = {}) => ({ type: 'system', subtype: 'task_started', task_id, description: task_id, ...extra });
  it('counts subagents that are still running, not background commands', () => {
    const tasks = new Map();
    applyTaskEvent(tasks, started('a1', { subagent_type: 'general-purpose' }));
    applyTaskEvent(tasks, started('a2', { subagent_type: 'Explore' }));
    applyTaskEvent(tasks, started('sh1'));
    expect(runningSubagents(tasks)).toBe(2);
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed' });
    expect(runningSubagents(tasks)).toBe(1);
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_updated', task_id: 'a2', patch: { status: 'killed' } });
    expect(runningSubagents(tasks)).toBe(0);
    // The background command is still going, and does not hold the session.
    expect(runningTasks(tasks).map((t) => t.taskId)).toEqual(['sh1']);
  });
  it('says so on the session row', () => {
    expect(handedOutActivity(1, 0)).toBe('Waiting for 1 subagent');
    expect(handedOutActivity(3, 0)).toBe('Waiting for 3 subagents');
    expect(handedOutActivity(0, 1)).toBe('Waiting for 1 child session');
    expect(handedOutActivity(2, 4)).toBe('Waiting for 2 subagents and 4 child sessions');
    expect(handedOutActivity(0, 0)).toBe('');
  });
});

import { BACKGROUND_COMMAND_LIMIT_MS, commandsHoldFor, runningCommands } from '../sdk-session.js';

describe('runningCommands', () => {
  const started = (task_id: string, extra: Record<string, unknown> = {}) => ({ type: 'system', subtype: 'task_started', task_id, description: task_id, ...extra });
  const T0 = 1_000_000;
  it('counts background commands still at work, not subagents or housekeeping', () => {
    const tasks = new Map<string, SdkTask>();
    applyTaskEvent(tasks, started('sh1', { is_backgrounded: true }), T0);
    applyTaskEvent(tasks, started('a1', { subagent_type: 'general-purpose' }), T0);
    applyTaskEvent(tasks, started('watch', { ambient: true }), T0);
    expect(runningCommands(tasks, T0 + 1000)).toBe(1);
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_notification', task_id: 'sh1', status: 'completed' }, T0 + 2000);
    expect(runningCommands(tasks, T0 + 2000)).toBe(0);
  });
  it('takes a command that has run past the limit for a server', () => {
    const tasks = new Map<string, SdkTask>();
    applyTaskEvent(tasks, started('dev'), T0);
    applyTaskEvent(tasks, started('build'), T0 + 60_000);
    expect(runningCommands(tasks, T0 + BACKGROUND_COMMAND_LIMIT_MS - 1)).toBe(2);
    expect(commandsHoldFor(tasks, T0 + BACKGROUND_COMMAND_LIMIT_MS - 1)).toBe(60_001);
    expect(runningCommands(tasks, T0 + BACKGROUND_COMMAND_LIMIT_MS)).toBe(1);
    expect(runningCommands(tasks, T0 + BACKGROUND_COMMAND_LIMIT_MS + 60_000)).toBe(0);
    expect(commandsHoldFor(tasks, T0 + BACKGROUND_COMMAND_LIMIT_MS + 60_000)).toBe(0);
    // Still listed in the chat panel: it does run.
    expect(runningTasks(tasks)).toHaveLength(2);
  });
  it('keeps the start time when progress arrives', () => {
    const tasks = new Map<string, SdkTask>();
    applyTaskEvent(tasks, started('sh1'), T0);
    applyTaskEvent(tasks, { type: 'system', subtype: 'task_progress', task_id: 'sh1', description: 'still going' }, T0 + 5000);
    expect(tasks.get('sh1')!.startedAt).toBe(T0);
  });
});
