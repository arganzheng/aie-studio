import { describe, expect, it } from 'vitest';
import type { ClaudeQuotaWindow } from '../claude-usage.js';
import { decideQuota, hasReset, modelWindowOf, pausePrompt, quotaGuardOf, switchNotice } from '../quota-guard.js';

const w = (key: string, short: string, usedPercent: number, resetAt: string | null = '2026-12-05T00:00:00Z'): ClaudeQuotaWindow =>
  ({ key, label: key.startsWith('model:') || key.includes('_opus') ? `Weekly · ${short}` : short, short, usedPercent, resetAt });
const windows = (fiveHour: number, week: number, fable: number, opus?: number): ClaudeQuotaWindow[] => [
  w('five_hour', '5h', fiveHour), w('seven_day', 'wk', week), w('model:Fable', 'Fable', fable),
  ...(opus === undefined ? [] : [w('seven_day_opus', 'Opus', opus)]),
];
const cfg = quotaGuardOf({});

describe('quotaGuardOf', () => {
  it('is on at 95 % with the latest Opus unless set otherwise', () => {
    expect(quotaGuardOf(undefined)).toEqual({ on: true, threshold: 95, fallback: 'opus' });
    expect(quotaGuardOf({ quotaGuard: false, quotaGuardThreshold: 98, quotaGuardFallback: ' sonnet ' })).toEqual({ on: false, threshold: 98, fallback: 'sonnet' });
  });
  it('ignores a threshold out of range', () => {
    expect(quotaGuardOf({ quotaGuardThreshold: 100 }).threshold).toBe(95);
    expect(quotaGuardOf({ quotaGuardThreshold: 10 }).threshold).toBe(95);
  });
});

describe('modelWindowOf', () => {
  it('finds the window that counts the model alone', () => {
    const ws = windows(10, 75, 97, 20);
    expect(modelWindowOf('claude-fable-5-2', ws)?.key).toBe('model:Fable');
    expect(modelWindowOf('fable', ws)?.key).toBe('model:Fable');
    expect(modelWindowOf('opus', ws)?.key).toBe('seven_day_opus');
    expect(modelWindowOf('claude-haiku-4-5', ws)).toBeNull();
  });
});

describe('decideQuota', () => {
  it('leaves a session alone below the threshold', () => {
    expect(decideQuota('claude-fable-5-2', windows(10, 75, 94), cfg)).toEqual({ kind: 'none' });
  });
  it('switches when only the model window is nearly full', () => {
    const d = decideQuota('claude-fable-5-2', windows(10, 75, 97), cfg);
    expect(d).toMatchObject({ kind: 'switch', to: 'opus', window: { key: 'model:Fable' } });
  });
  it('follows the threshold the user set', () => {
    expect(decideQuota('claude-fable-5-2', windows(10, 75, 97), { ...cfg, threshold: 98 }).kind).toBe('none');
  });
  it('pauses when a shared window is nearly full, whatever the model', () => {
    expect(decideQuota('claude-fable-5-2', windows(10, 96, 97), cfg)).toMatchObject({ kind: 'pause', window: { key: 'seven_day' } });
    expect(decideQuota('claude-haiku-4-5', windows(99, 96, 0), cfg)).toMatchObject({ kind: 'pause', window: { key: 'five_hour' } });
  });
  it('pauses when the fallback has no room either', () => {
    expect(decideQuota('claude-fable-5-2', windows(10, 75, 97, 96), cfg)).toMatchObject({ kind: 'pause', window: { key: 'model:Fable' } });
    expect(decideQuota('claude-fable-5-2', windows(10, 75, 97), { ...cfg, fallback: 'fable' })).toMatchObject({ kind: 'pause' });
  });
  it('does nothing for a session already on a model with room, or when off', () => {
    expect(decideQuota('opus', windows(10, 75, 97, 20), cfg)).toEqual({ kind: 'none' });
    expect(decideQuota('claude-fable-5-2', windows(10, 75, 97), { ...cfg, on: false })).toEqual({ kind: 'none' });
    expect(decideQuota(null, windows(10, 75, 97), cfg)).toEqual({ kind: 'none' });
  });
});

describe('hasReset', () => {
  const then = { usedPercent: 97, resetAt: '2026-12-05T00:00:00Z' };
  it('is true once the reset time has passed', () => {
    expect(hasReset(then, w('model:Fable', 'Fable', 97), Date.parse('2026-12-04T23:59:00Z'))).toBe(false);
    expect(hasReset(then, w('model:Fable', 'Fable', 97), Date.parse('2026-12-05T00:00:01Z'))).toBe(true);
  });
  it('is true when the window reads far lower, and false when it is gone', () => {
    expect(hasReset({ ...then, resetAt: null }, w('model:Fable', 'Fable', 3), 0)).toBe(true);
    expect(hasReset({ ...then, resetAt: null }, null, 0)).toBe(false);
  });
});

describe('texts', () => {
  it('say what happened and when the window resets', () => {
    const fable = w('model:Fable', 'Fable', 97.4);
    expect(switchNotice('claude-fable-5-2', 'opus', fable)).toBe('Weekly · Fable quota is 97% used: switched from claude-fable-5-2 to opus so the work can go on. It resets at 2026-12-05 00:00 UTC.');
    expect(pausePrompt(fable)).toContain('[Quota guard]');
  });
});
