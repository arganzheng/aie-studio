import { describe, expect, it } from 'vitest';
import { modelToResume, saysModelSet, typedModel, withGuardNotes, type GuardNote } from '../session-models.js';
import { normalizeSessionModels } from '../store.js';

const T = Date.parse('2026-12-01T10:04:59Z');
const iso = (s: number) => new Date(T + s * 1000).toISOString();
const reply = (model: string, s: number) => ({ type: 'assistant', message: { model }, timestamp: iso(s) });

describe('modelToResume', () => {
  const choice = { model: 'opus', by: 'user' as const, at: T };
  it('is the last switch, also when no reply followed it', () => {
    expect(modelToResume(choice, [reply('claude-fable-5-2', -30)])).toBe('opus');
    expect(modelToResume(choice, [reply('claude-opus-5-5', 600)])).toBe('opus');
    expect(modelToResume(choice, [])).toBe('opus');
  });
  it('gives way to a model the session was switched to elsewhere since', () => {
    expect(modelToResume(choice, [reply('claude-sonnet-5-5', 600), reply('<synthetic>', 700)])).toBe('');
  });
  it('is left to claude when nothing was chosen', () => expect(modelToResume(undefined, [reply('x', 0)])).toBe(''));
});

describe('a typed /model', () => {
  it('counts only once claude says it switched', () => {
    expect(typedModel(' /model sonnet ')).toBe('sonnet');
    expect(typedModel('/model')).toBeNull();
    expect(typedModel('what does /model opus do')).toBeNull();
    expect(saysModelSet('Set model to `Sonnet 5.5` for this session only')).toBe(true);
    expect(saysModelSet("Model 'nosuchmodel' not found")).toBe(false);
  });
});

describe('withGuardNotes', () => {
  const u = (content: string, s: number) => ({ type: 'user', message: { content }, timestamp: iso(s) });
  const cmd = (args: string, s: number) => [u('<local-command-caveat>x</local-command-caveat>', s), u(`<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>${args}</command-args>`, s), u('<local-command-stdout>Set model to `opus`</local-command-stdout>', s)];
  const note: GuardNote = { id: 'n', at: T - 50, kind: 'switched', text: 't', to: 'opus' };
  // As claude wrote it: the switch at 0 s recorded after the turn's end.
  const a = reply('claude-fable-5-2', -10), b = reply('claude-opus-5-5', 6), c = reply('claude-opus-5-5', 34), d = u('next', 428);
  it('puts the note where the switch happened and drops the late card', () => {
    expect(withGuardNotes([a, b, c, ...cmd('opus', 0), d], [note], { until: null })).toEqual([a, { type: 'quota_notice', ...note }, b, c, d]);
  });
  it('leaves the user\'s own switches alone', () => {
    const mine = [a, ...cmd('claude-fable-5-2', 1), ...cmd('opus', 60), b];
    const out = withGuardNotes(mine, [note], { until: null });
    expect(out.filter((e) => e.type !== 'quota_notice')).toEqual(mine);
  });
  it('shows a note on one page only', () => {
    expect(withGuardNotes([c, d], [note], { until: null })).toEqual([c, d]);
    expect(withGuardNotes([a], [note], { until: T + 6000 })).toHaveLength(2);
    expect(withGuardNotes([a], [note], { until: T - 5000 })).toEqual([a]);
  });
  it('drops the notes from before the last compaction, keeps the one about it', () => {
    // What claude returns after a compaction: the summary, then messages it
    // kept (older than the summary), then what came after.
    const summary = u('This session is being continued from a previous conversation', 100);
    const kept = reply('claude-opus-5-5', 90), next = u('go on', 200);
    const compacted = (id: string, s: number): GuardNote => ({ id, at: T + s * 1000, kind: 'compacted', text: id });
    const out = withGuardNotes([summary, kept, next], [compacted('first', -9000), compacted('second', -500), compacted('last', 101)], { until: null });
    expect(out).toEqual([summary, kept, { type: 'quota_notice', ...compacted('last', 101) }, next]);
  });
});

it('normalizeSessionModels drops what it cannot use', () => {
  expect(normalizeSessionModels({ a: { choice: { model: 'opus', by: 'user', at: 1 } }, b: { choice: { model: '', by: 'x' } }, c: null })).toEqual({ a: { choice: { model: 'opus', by: 'user', at: 1 } } });
});

it('normalizeSessionModels keeps auto-compact notes (Session.contextUsage levels)', () => {
  const n = { id: 'n1', at: 5, kind: 'compacted', text: 'Compacted the conversation' };
  expect(normalizeSessionModels({ s: { notes: [n, { ...n, id: 'n2', kind: 'bogus' }] } })).toEqual({ s: { notes: [n] } });
});
