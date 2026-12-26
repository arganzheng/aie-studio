import { describe, expect, it } from 'vitest';
import { btwQuestion } from '../commandPicker';
import { openTab, parseSideState, type SideState } from '../sidePanel';
import { sideTranscript, unanswered, withoutRestartNotes, type SideLine } from '../sideChat';

describe('side conversation', () => {
  const q: SideLine = { role: 'user', text: 'why?', sent: '> passage\n\nwhy?' };
  const a: SideLine = { role: 'assistant', text: 'because' };
  const tool: SideLine = { role: 'tool', text: 'Read a.ts' };
  it('is retold with what each question quoted, without notes and tool calls', () => {
    expect(sideTranscript([q, tool, a, { role: 'note', text: 'Stopped.' }])).toBe('Me: > passage\n\nwhy?\n\nClaude: because');
  });
  it('finds the question left without an answer', () => {
    expect(unanswered([])).toBeNull();
    expect(unanswered([q, a])).toBeNull();
    expect(unanswered([a, q])).toBe(q);
    expect(unanswered([q, a, tool])).toBe(q);
    expect(unanswered([q, { role: 'note', text: 'Stopped.' }])).toBeNull();
  });
  it('drops the restart notes older versions kept', () => {
    expect(withoutRestartNotes([q, { role: 'note', text: 'Reconnected: a fresh copy' }, { role: 'note', text: 'Started again from the session as it is now' }, a])).toEqual([q, a]);
  });
});

describe('/btw', () => {
  it('reads the question of a /btw message', () => {
    expect(btwQuestion('/btw why did you pick X?')).toBe('why did you pick X?');
    expect(btwQuestion('  /btw\nmulti\nline ')).toBe('multi\nline');
    expect(btwQuestion('/btw')).toBe('');
    expect(btwQuestion('/btwx')).toBeNull();
    expect(btwQuestion('tell me /btw')).toBeNull();
  });
  it('one side chat per session, kept across a reload', () => {
    const s: SideState = { tabs: [{ id: 'a', kind: 'changes', target: '@follow' }], active: 'a' };
    const one = openTab(s, { kind: 'btw', sessionId: 's1', label: 'Fix login' }, () => 'b');
    const again = openTab({ ...one, active: 'a' }, { kind: 'btw', sessionId: 's1', label: 'Fix login' }, () => 'c');
    expect([again.tabs.length, again.active]).toEqual([2, 'b']);
    expect(openTab(one, { kind: 'btw', sessionId: 's2', label: 'Other' }, () => 'd').tabs.length).toBe(3);
    expect(parseSideState(JSON.stringify(one), false).tabs.map((t) => t.kind)).toEqual(['changes', 'btw']);
  });
});
