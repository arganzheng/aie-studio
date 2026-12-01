import { describe, expect, it } from 'vitest';
import { createPanelCache, joinCached, mountedOnProjectOpen, type CachedMsg } from '../panelCache';

const m = (id: string, uuid?: string): CachedMsg => ({ id, role: 'user', uuid });

describe('createPanelCache', () => {
  it('drops the session left longest ago', () => {
    const c = createPanelCache<number>(2);
    c.put('a', 1); c.put('b', 2); c.put('a', 3); c.put('c', 4);
    expect([c.get('a'), c.get('b'), c.get('c'), c.size()]).toEqual([3, undefined, 4, 2]);
    c.drop('a');
    expect(c.get('a')).toBeUndefined();
  });
});

describe('joinCached', () => {
  it('keeps the older pages and the ids already shown', () => {
    const r = joinCached([m('1', 'a'), m('2', 'b'), m('3', 'c')], [m('x', 'b'), m('y', 'c'), m('z', 'd')]);
    expect(r.older?.map((x) => x.id)).toEqual(['1']);
    expect(r.page.map((x) => x.id)).toEqual(['2', '3', 'z']);
  });
  it('shows the page alone when the cache does not reach it', () => {
    expect(joinCached([m('1', 'a')], [m('x', 'k')]).older).toBeNull();
    expect(joinCached([m('1', 'a')], []).older).toBeNull();
    expect(joinCached([m('1')], [m('x')]).older).toBeNull();
  });
  it('drops what the stored conversation no longer has', () => {
    const r = joinCached([m('1', 'a'), m('2', 'b'), m('3', 'gone'), m('4')], [m('x', 'b')]);
    expect([...r.older!, ...r.page].map((x) => x.id)).toEqual(['1', '2']);
  });
  it('matches tool calls by their call id and never repeats an id', () => {
    const t = (id: string): CachedMsg => ({ id, role: 'tool', toolUseId: 'T' });
    expect(joinCached([t('1')], [t('x'), t('y')]).page.map((x) => x.id)).toEqual(['1', 'y']);
  });
});

describe('mountedOnProjectOpen', () => {
  it('leaves stored sessions for when they are clicked', () => {
    const tabs = [
      { id: 's', type: 'claude-sdk', resumeId: 'r' }, { id: 'n', type: 'claude-sdk' },
      { id: 'p', type: 'claude-sdk', resumeId: 'r', initialPrompt: 'hi' }, { id: 'f', type: 'file' },
    ];
    expect([...mountedOnProjectOpen(new Set(['s', 'n', 'p', 'f', 'other']), tabs)]).toEqual(['n', 'p', 'f', 'other']);
  });
});
