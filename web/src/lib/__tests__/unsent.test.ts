import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_AUTO_RESEND_AGE_MS, _forgetMemory, acknowledged, forReconnect, loadUnsent, markFailed, newMessageId, saveUnsent, type Unsent } from '../unsent';

const msg = (id: string, over: Partial<Unsent> = {}): Unsent => ({ id, text: id, images: [], mode: 'now', at: 1000, state: 'sending', ...over });

function fakeStore(limit = Infinity) {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { if (v.length > limit) throw new Error('quota'); m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

beforeEach(() => _forgetMemory());

describe('unsent messages', () => {
  it('keeps a message until the server has it', () => {
    const items = [msg('a'), msg('b')];
    expect(acknowledged(items, ['a']).map((x) => x.id)).toEqual(['b']);
    expect(acknowledged(items, ['other'])).toBe(items);
  });

  it('sends again, in order, what a dead connection swallowed', () => {
    const { items, resend } = forReconnect([msg('a'), msg('b')], 2000);
    expect(resend.map((x) => x.id)).toEqual(['a', 'b']);
    expect(items).toHaveLength(2); // still unsent until acknowledged
  });

  it('leaves failed and old ones to the user', () => {
    const now = 1000 + MAX_AUTO_RESEND_AGE_MS + 1;
    const { items, resend } = forReconnect([msg('old'), msg('no', { state: 'failed', at: now }), msg('new', { at: now })], now);
    expect(resend.map((x) => x.id)).toEqual(['new']);
    expect(items.map((x) => x.state)).toEqual(['failed', 'failed', 'sending']);
  });

  it('marks only the ones asked for', () => {
    expect(markFailed([msg('a'), msg('b')], ['b']).map((x) => x.state)).toEqual(['sending', 'failed']);
    expect(markFailed([msg('a'), msg('b')]).map((x) => x.state)).toEqual(['failed', 'failed']);
  });

  it('survives a reload, per session', () => {
    const store = fakeStore();
    saveUnsent('s1', [msg('a')], store);
    _forgetMemory();
    expect(loadUnsent('s1', store).map((x) => x.id)).toEqual(['a']);
    expect(loadUnsent('s2', store)).toEqual([]);
    saveUnsent('s1', [], store);
    expect(store.m.size).toBe(0);
  });

  it('outlives the panel even when too big to store', () => {
    const store = fakeStore(10);
    saveUnsent('s1', [msg('a')], store);
    expect(loadUnsent('s1', store).map((x) => x.id)).toEqual(['a']);
  });

  it('ignores a store it cannot read', () => {
    const store = fakeStore();
    store.m.set('aie.unsent.s1', '{oops');
    expect(loadUnsent('s1', store)).toEqual([]);
    store.m.set('aie.unsent.s1', '[{"id":1}]');
    expect(loadUnsent('s1', store)).toEqual([]);
  });

  it('gives every message an id of its own', () => {
    expect(newMessageId()).not.toBe(newMessageId());
    expect(newMessageId().length).toBeGreaterThanOrEqual(32);
  });
});
