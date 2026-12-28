import { describe, expect, it } from 'vitest';
import { changeCounts, editCounts, formatDuration, groupWork, isStructured, asksUser, thoughtGroupMs, type WorkMsg } from '../workGroups';

let n = 0;
const user = (): WorkMsg => ({ id: `u${n++}`, role: 'user' });
const text = (t: string, at?: number): WorkMsg => ({ id: `a${n++}`, role: 'assistant', text: t, at });
const think = (at?: number, ms?: number): WorkMsg => ({ id: `k${n++}`, role: 'thinking', text: '', at, ms });
const tool = (name: string, input: any = {}, at?: number, doneAt?: number, output = 'ok', step?: string): WorkMsg => ({ id: `t${n++}`, role: 'tool', name, input, at, doneAt, output, step });
const kinds = (items: ReturnType<typeof groupWork>) => items.map((i) => (i.kind === 'group' ? `G${i.steps}` : i.msg.role === 'assistant' ? 'T' : i.msg.role === 'tool' ? 'C' : i.msg.role[0].toUpperCase()));

describe('work groups', () => {
  it('keeps notes inside the work and ends a group at messages meant for the user', () => {
    const items = groupWork([
      user(), text('Plan: do X.'), tool('Bash'), text('Next, the server:'), tool('Read'), tool('Edit', { old_string: 'a', new_string: 'b' }),
      text('Tests pass; now the screenshots.'), tool('Bash'),
      text('Which port should I use?'), tool('Bash'), text('Done: all good.'),
    ], false);
    // "Plan: do X." answers the user: shown. The remarks after it are notes. The question breaks.
    expect(kinds(items)).toEqual(['U', 'T', 'G4', 'T', 'G1', 'T']);
    const g = items[2];
    expect(g.kind === 'group' && g.rows.map((r) => r.kind)).toEqual(['tool', 'note', 'tool', 'edit', 'note', 'tool']);
  });
  it('shows the reply to a message written while Claude worked, outside the work', () => {
    const items = groupWork([
      user(), text('Plan: do X.'), tool('Bash'), text('Next, the server:'), tool('Read'),
      // Written mid-turn; the call Claude was already making comes first.
      user(), think(), tool('Bash'), think(), text('Got it. I will read the new comments too.'), tool('Bash'), text('And now the rest.'), tool('Bash'),
      text('Done.'),
    ], false);
    expect(kinds(items)).toEqual(['U', 'T', 'G2', 'U', 'G1', 'T', 'G2', 'T']);
    const last = items[6];
    expect(last.kind === 'group' && last.rows.map((r) => r.kind)).toEqual(['tool', 'note', 'tool']);
  });
  it('shows what Claude says to an answered question form outside the work', () => {
    const items = groupWork([
      user(), text('Plan.'), tool('Bash'), tool('AskUserQuestion', {}, undefined, undefined, 'User has answered your questions: …'),
      think(), text('All three, then. I will write them one by one.'), tool('Bash'), text('First one is in.'), tool('Bash'), text('Done.'),
    ], false);
    expect(kinds(items)).toEqual(['U', 'T', 'G1', 'C', 'G0', 'T', 'G2', 'T']);
    // A form still waiting for its answer has not been answered.
    const waiting = { id: `t${n++}`, role: 'tool', name: 'AskUserQuestion', input: {} } as WorkMsg;
    expect(kinds(groupWork([user(), text('Plan.'), tool('Bash'), waiting], true))).toEqual(['U', 'T', 'G1', 'C']);
  });
  it('does not take what follows a finished background task or a stopped turn for a reply', () => {
    const notice = { id: `u${n++}`, role: 'user', text: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>' } as WorkMsg;
    const items = groupWork([user(), text('Plan.'), tool('Bash'), notice, text('The build is through; next the tests.'), tool('Bash'), text('Done.')], false);
    expect(kinds(items)).toEqual(['U', 'T', 'G2', 'T']);
    const stopped = { id: `u${n++}`, role: 'user', text: '[Request interrupted by user]' } as WorkMsg;
    const after = groupWork([user(), text('Plan.'), tool('Bash'), stopped, text('Carrying on with it.'), tool('Bash'), text('Done.')], false);
    expect(kinds(after)).toEqual(['U', 'T', 'G1', 'U', 'G1', 'T']);
  });
  it('lets a structured report break the work', () => {
    const items = groupWork([user(), tool('Bash'), text('Found:\n- one\n- two'), tool('Bash'), text('ok')], false);
    expect(kinds(items)).toEqual(['U', 'G1', 'T', 'G1', 'T']);
  });
  it('folds calls made in one response into one row, keeps edits and tasks apart', () => {
    const items = groupWork([
      user(), tool('Bash', {}, undefined, undefined, 'ok', 's1'), tool('Read', {}, undefined, undefined, 'ok', 's1'), tool('Grep', {}, undefined, undefined, 'ok', 's1'),
      tool('TaskCreate', { subject: 'Ship it' }, undefined, undefined, 'Task #7 created successfully: Ship it'),
      tool('TaskUpdate', { taskId: '7', status: 'in_progress' }),
      tool('Bash'), tool('Bash'), think(), tool('Write', { content: 'a\nb\n' }), text('done'),
    ], false);
    const g = items[1];
    if (g.kind !== 'group') throw new Error('no group');
    expect(g.rows.map((r) => r.kind)).toEqual(['batch', 'task', 'task', 'tool', 'tool', 'thought', 'edit']);
    expect(g.rows[2].kind === 'task' && g.rows[2].label).toBe('Started task Ship it');
    expect(g.add).toBe(2);
    expect(g.steps).toBe(8);
  });
  it('times the work and the thinking, and marks the last group running', () => {
    const items = groupWork([user(), think(10_000), tool('Bash', {}, 12_000, 20_000), think(27_000), tool('Bash', {}, 27_500)], true);
    const g = items[1];
    if (g.kind !== 'group') throw new Error('no group');
    expect(g.start).toBe(10_000);
    expect(g.end).toBe(27_500);
    expect(g.running).toBe(true);
    // The second thought: 20 s (previous call done) → 27 s.
    expect(g.rows[2]).toMatchObject({ kind: 'thought', ms: 7_000 });
  });
  it("keeps the latest work running when a remark or the turn's reply follows it", () => {
    // A report shown after the work while Claude (or its background tasks) still works.
    const items = groupWork([user(), tool('Bash'), tool('Agent'), text('Both agents restarted:\n- one\n- two')], true);
    expect(kinds(items)).toEqual(['U', 'G2', 'T']);
    expect(items[1]).toMatchObject({ kind: 'group', running: true });
    // Not across the user's own message, nor a question form.
    const after = groupWork([user(), tool('Bash'), text('Done:\n- a\n- b'), user()], true);
    expect(after[1]).toMatchObject({ kind: 'group', running: false });
    const form = groupWork([user(), tool('Bash'), tool('AskUserQuestion')], true);
    expect(form[1]).toMatchObject({ kind: 'group', running: false });
    // Nothing is running once the work and its background tasks are over.
    expect(groupWork([user(), tool('Bash'), text('Done:\n- a\n- b')], false)[1]).toMatchObject({ running: false });
  });
  it('calls a group of only thinking a thought', () => {
    const items = groupWork([user(), think(1, 9_000), text('Sure.')], false);
    expect(items[1]).toMatchObject({ kind: 'group', thoughtOnly: true, steps: 0 });
  });
  it('never folds a question form', () => {
    expect(kinds(groupWork([user(), tool('Bash'), tool('AskUserQuestion'), tool('Bash'), text('x')], false))).toEqual(['U', 'G1', 'C', 'G1', 'T']);
  });
  it('counts changed lines', () => {
    expect(changeCounts('a\nb\nc', 'a\nB\nc\nd')).toEqual({ add: 2, del: 1 });
    expect(editCounts('MultiEdit', { edits: [{ old_string: 'x', new_string: 'y\nz' }] })).toEqual({ add: 2, del: 1 });
    expect(editCounts('Write', { content: 'one\ntwo\n' })).toEqual({ add: 2, del: 0 });
  });
  it('tells reports and questions', () => {
    expect(isStructured('| a | b |')).toBe(true);
    expect(isStructured('Next, the tests:')).toBe(false);
    expect(asksUser('要我继续吗？')).toBe(true);
    expect(asksUser('Done.\n<!--status needs-you: Pick one-->')).toBe(true);
  });
  it('times a group of only thinking as measured, else from its times', () => {
    const only = (...msgs: WorkMsg[]) => { const g = groupWork(msgs, false)[0]; return g.kind === 'group' && g.thoughtOnly ? thoughtGroupMs(g) : undefined; };
    expect(only(think(1_000, 6_000))).toBe(6_000);
    expect(only(think(1_000, 6_000), think(7_000, 2_000))).toBe(8_000);
    expect(only(think(1_000))).toBe(0);
    expect(only(think())).toBeNull();
  });
  it('formats durations', () => {
    expect(formatDuration(39_400)).toBe('39s');
    expect(formatDuration(127_000)).toBe('2m 7s');
    expect(formatDuration(3_780_000)).toBe('1h 3m');
  });
});
