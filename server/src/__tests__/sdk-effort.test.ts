import { describe, expect, it, vi } from 'vitest';
import { changeEffort, termsOf } from '../sdk-session.js';
import { normalizeChildTerms } from '../store.js';

const entryWith = (applyFlagSettings: (s: unknown) => Promise<void>) =>
  ({ q: { applyFlagSettings }, effort: 'high', effortChosen: false }) as unknown as Parameters<typeof changeEffort>[0];

describe('changeEffort', () => {
  it('sends the level just picked, not the one before it', async () => {
    const apply = vi.fn(async () => {});
    const e = entryWith(apply);
    await changeEffort(e, 'low');
    expect(apply).toHaveBeenLastCalledWith({ effortLevel: 'low' });
    expect(e).toMatchObject({ effort: 'low', effortChosen: true });
    await changeEffort(e, '');
    expect(apply).toHaveBeenLastCalledWith({ effortLevel: null });
    expect(e).toMatchObject({ effort: '', effortChosen: true });
  });
  it('keeps the old level when claude refuses', async () => {
    const e = entryWith(async () => { throw new Error('no'); });
    await expect(changeEffort(e, 'low')).rejects.toThrow('no');
    expect(e).toMatchObject({ effort: 'high', effortChosen: false });
  });
});

describe('effort in the session terms', () => {
  const base = { resultSchema: null, mode: 'bypassPermissions' as const };
  it('is kept only when picked in the session, the default included', () => {
    expect(termsOf({ ...base, effort: 'high', effortChosen: false })).toEqual({});
    expect(termsOf({ ...base, effort: 'high', effortChosen: true })).toEqual({ effort: 'high' });
    expect(termsOf({ ...base, effort: '', effortChosen: true })).toEqual({ effort: 'default' });
  });
  it('survives the round trip to disk, unknown levels do not', () => {
    expect(normalizeChildTerms({ a: { effort: 'max' }, b: { effort: 'default' }, c: { effort: 'huge' }, d: { mode: 'plan', effort: 'low' } }))
      .toEqual({ a: { effort: 'max' }, b: { effort: 'default' }, d: { mode: 'plan', effort: 'low' } });
  });
});
