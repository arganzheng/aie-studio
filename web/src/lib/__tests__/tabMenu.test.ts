import { describe, expect, it } from 'vitest';
import type { Tab } from '../../types';
import { copyItem, duplicateBlocked, insertAfter, orderPinned, otherTabs, rememberClosed, reopenClosed, tabsToTheRight, togglePin } from '../tabMenu';

const file = (id: string, pinned = false): Tab => ({ id, type: 'file', path: `/p/${id}`, ...(pinned ? { pinned: true } : {}) });
const sdk = (id: string, resumeId?: string): Tab => ({ id, type: 'claude-sdk', resumeId });
const ids = (tabs: readonly Tab[]) => tabs.map((t) => t.id).join('');

describe('pinning', () => {
  it('puts a pinned tab after the ones already pinned', () => {
    const next = togglePin([file('a', true), file('b'), file('c')], 'c');
    expect(ids(next)).toBe('acb');
    expect(next[1].pinned).toBe(true);
  });
  it('unpins to the front of the rest and drops the flag', () => {
    const next = togglePin([file('a', true), file('b', true), file('c')], 'a');
    expect(ids(next)).toBe('bac');
    expect('pinned' in next[1]).toBe(false);
  });
  it('orders pinned first, otherwise unchanged', () => {
    expect(ids(orderPinned([file('a'), file('b', true), file('c'), file('d', true)]))).toBe('bdac');
  });
});

describe('closing several', () => {
  const tabs = [file('a', true), file('b'), file('c'), file('d')];
  it('spares the tab itself and pinned ones', () => {
    expect(ids(otherTabs(tabs, 'c'))).toBe('bd');
    expect(ids(tabsToTheRight(tabs, 'b'))).toBe('cd');
    expect(ids(tabsToTheRight([file('a', true), file('b', true), file('c')], 'a'))).toBe('c');
    expect(tabsToTheRight(tabs, 'd')).toEqual([]);
    expect(tabsToTheRight(tabs, 'nope')).toEqual([]);
  });
});

describe('duplicate', () => {
  it('goes next to the original, or after the pinned ones', () => {
    expect(ids(insertAfter([file('a'), file('b')], 'a', file('x')))).toBe('axb');
    expect(ids(insertAfter([file('a', true), file('b', true), file('c')], 'a', file('x')))).toBe('abxc');
    expect(ids(insertAfter([file('a')], 'gone', file('x')))).toBe('ax');
  });
  it('is for files and started SDK sessions', () => {
    expect(duplicateBlocked(file('a'))).toBeNull();
    expect(duplicateBlocked(sdk('a', 's1'))).toBeNull();
    expect(duplicateBlocked(sdk('a'))).toBeTruthy();
    expect(duplicateBlocked({ id: 'a', type: 'devin', resumeId: 's' })).toBeTruthy();
    expect(duplicateBlocked({ id: 'a', type: 'editor', path: '/p' })).toBeTruthy();
  });
});

describe('copyItem', () => {
  it('copies the whole id or the path', () => {
    expect(copyItem(sdk('a', 'session-id'))).toEqual({ label: 'Copy Session ID', text: 'session-id' });
    expect(copyItem(file('a'))).toEqual({ label: 'Copy Path', text: '/p/a' });
    expect(copyItem({ id: 'o', type: 'observe', origin: { type: 'session', key: 's' } })).toBeNull();
  });
});

describe('reopening', () => {
  it('restores tabs closed together, in place', () => {
    const before = [file('a'), file('b'), file('c'), file('d')];
    let stack = rememberClosed([], 'p', before, new Set(['b', 'd']));
    let tabs: Tab[] = [file('a'), file('c')];
    const one = reopenClosed(stack, 'p', tabs)!;
    expect(ids(one.tabs)).toBe('abc');
    ({ stack, tabs } = one);
    const two = reopenClosed(stack, 'p', tabs)!;
    expect(ids(two.tabs)).toBe('abcd');
    expect(reopenClosed(two.stack, 'p', two.tabs)).toBeNull();
  });
  it('is per project', () => {
    const stack = rememberClosed([], 'p', [file('a')], new Set(['a']));
    expect(reopenClosed(stack, 'q', [])).toBeNull();
  });
  it('goes to the tab that already has the session', () => {
    const stack = rememberClosed([], 'p', [sdk('a', 's1')], new Set(['a']));
    const r = reopenClosed(stack, 'p', [sdk('z', 's1')])!;
    expect(ids(r.tabs)).toBe('z');
    expect(r.activate).toBe('z');
  });
});
