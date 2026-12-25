import { describe, expect, it } from 'vitest';
import { moveWorkspace } from '../moveSession';
import type { Batch, ProjectWorkspace, Tab } from '../../types';

const batch = (id: string, keys: string[]): Batch => ({ id, name: id, status: 'draft', createdAt: 0, comments: keys.map((key) => ({ id: key, text: 'x', createdAt: 0, tab: { type: 'session', key } })) });
const mark = (key: string) => ({ id: `m-${key}`, label: '', tab: { type: 'session', key }, anchor: 'u:1', createdAt: 0 });
const from: ProjectWorkspace = {
  tabs: [
    { id: 'a', type: 'claude-sdk', resumeId: 's1', title: 'One' },
    { id: 'b', type: 'session', resumeId: 'other', title: 'Other' },
    { id: 'c', type: 'observe', origin: { type: 'session', key: 's1' }, title: 'o' },
    { id: 'd', type: 'subagent', sessionId: 's1', agentId: 'x', title: 'sub' },
    { id: 'e', type: 'devin', resumeId: 's1', title: 'Devin with the same id' },
    { id: 'f', type: 'claude-sdk', title: 'blank' },
    { id: 'g', type: 'session', resumeId: 'child', title: 'Child' },
  ] as Tab[],
  batches: [batch('mine', ['s1', 'child']), batch('mixed', ['s1', 'other']), batch('empty', [])],
  bookmarks: [mark('s1'), mark('other')],
};

describe('moveWorkspace', () => {
  it('takes what is about the moved sessions along, and nothing else', () => {
    const to: ProjectWorkspace = { tabs: [{ id: 'z', type: 'file', path: 'README.md' } as Tab], batches: [], bookmarks: [] };
    const out = moveWorkspace(from, to, ['s1', 'child']);
    expect(out.to.tabs.map((t) => t.id)).toEqual(['z', 'a', 'c', 'd', 'g']);
    expect(out.from.tabs.map((t) => t.id)).toEqual(['b', 'e', 'f']);
    expect(out.to.batches.map((b) => b.id)).toEqual(['mine']);
    expect(out.from.batches.map((b) => b.id)).toEqual(['mixed', 'empty']);
    expect(out.to.bookmarks.map((b) => b.id)).toEqual(['m-s1']);
    expect(out.from.bookmarks.map((b) => b.id)).toEqual(['m-other']);
  });
  it('copes with a project that has nothing yet', () => {
    expect(moveWorkspace(from, undefined, ['s1']).to.tabs).toHaveLength(3);
    expect(moveWorkspace(undefined, undefined, ['s1'])).toEqual({ from: { tabs: [], batches: [], bookmarks: [] }, to: { tabs: [], batches: [], bookmarks: [] } });
  });
});
